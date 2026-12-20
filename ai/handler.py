"""Consume successful transcription events and publish validated recipes."""

import logging
import os
from uuid import UUID

import boto3
from botocore.exceptions import ClientError

from backend.api import jobs

from .agent import generate_recipe
from .schemas import Recipe
from .tools import get_s3_object, put_s3_json

logger = logging.getLogger(__name__)
IGNORED = {"status": "ignored"}


def handler(event, context):
    detail = event.get("detail", {})
    job_id = detail.get("name")
    if detail.get("status") != "SUCCEEDED" or not isinstance(job_id, str):
        return IGNORED
    try:
        if str(UUID(job_id, version=4)) != job_id:
            return IGNORED
    except ValueError:
        return IGNORED
    db = jobs.table()
    job = jobs.read(db, "job#" + job_id)
    if (
        not job or job["job_id"] != job_id or not detail.get("executionArn")
        or job.get("execution_arn") != detail["executionArn"]
        or job["key"] not in (f"uploads/{job_id}.mp4", f"uploads/{job_id}.webm")
    ):
        return IGNORED
    bucket = os.environ["VIDEO_BUCKET"]
    s3 = boto3.client("s3")
    key = f"recipes/{job_id}.json"
    if jobs.state(job, jobs.now()) != "processing":
        if job["stage"] == "recipe_generation" and job["status"] in ("completed", "failed"):
            # Another writer won the race; recipe already persisted is idempotent.
            jobs.mirror(s3, bucket, job, "Job processing failed" if job["status"] == "failed" else None)
        return IGNORED

    status = "completed"
    if job["stage"] == "video_analysis":
        claim = {
            "Key": {"pk": job["pk"]},
            "ConditionExpression": (
                "execution_arn=:arn AND #status=:processing AND #stage=:stage "
                "AND deadline>:now AND #ttl>:now AND object_etag=:etag"
            ),
            "ExpressionAttributeNames": {"#status": "status", "#stage": "stage", "#ttl": "ttl"},
            "ExpressionAttributeValues": {
                ":arn": job["execution_arn"], ":stage": "video_analysis", ":processing": "processing",
                ":now": jobs.now(), ":etag": job["object_etag"], ":next": "recipe_generation",
            },
            "UpdateExpression": "SET #stage=:next",
        }
        try:
            db.update_item(**claim)
        except db.meta.client.exceptions.ConditionalCheckFailedException:
            return IGNORED
        try:
            recipe, analysis = generate_recipe(job_id, bucket, job["key"], int(job["samples"]) / 16000)
            # Persist raw video analysis (best-effort; never blocks recipe output).
            try:
                put_s3_json(bucket, f"analysis/{job_id}.json", analysis.model_dump(), if_none_match=True)
            except ClientError:
                logger.warning("Analysis write failed for %s", job_id)
            put_s3_json(bucket, key, recipe.model_dump(), if_none_match=True)
        except Exception as exc:  # noqa: BLE001 - keep model output and exception details private
            logger.error("Recipe processing failed for %s: %s", job_id, type(exc).__name__)
            status = "failed"
    elif job["stage"] == "recipe_generation":
        # Duplicate-processing guard: recipe already written.
        try:
            recipe = Recipe.model_validate_json(get_s3_object(bucket, key))
        except ClientError as exc:
            if exc.response["Error"]["Code"] in ("NoSuchKey", "404"):
                return IGNORED
            raise
        if recipe.job_id != job_id:
            return IGNORED
    else:
        return IGNORED

    # Conditional DynamoDB: complete the job and delete the browser lock.
    change = {
        "Key": {"pk": job["pk"]},
        "ConditionExpression": (
            "execution_arn=:arn AND #status=:processing AND #stage=:stage "
            "AND deadline>:now AND #ttl>:now AND object_etag=:etag"
        ),
        "ExpressionAttributeNames": {"#status": "status", "#stage": "stage", "#ttl": "ttl"},
        "ExpressionAttributeValues": {
            ":arn": job["execution_arn"], ":stage": "recipe_generation", ":processing": "processing",
            ":now": jobs.now(), ":etag": job["object_etag"], ":result": status,
        },
        "UpdateExpression": "SET #status=:result, " + ("completed_at=:now" if status == "completed" else "failure_code=:code"),
    }
    if status == "completed":
        change["ExpressionAttributeValues"][":now"] = jobs.now()
    else:
        change["ExpressionAttributeValues"][":code"] = "RecipeGenerationFailed"
    try:
        jobs.transact(db, [{"Update": change}, {"Delete": {
            "Key": {"pk": job["lock_pk"]},
            "ConditionExpression": "job_id=:job AND #ttl>:now",
            "ExpressionAttributeNames": {"#ttl": "ttl"},
            "ExpressionAttributeValues": {":job": job["job_id"], ":now": jobs.now()},
        }}])
    except db.meta.client.exceptions.TransactionCanceledException:
        if jobs.state(jobs.read(db, job["pk"]), jobs.now()) == "processing":
            raise
        return IGNORED
    job.update(status=status, stage="recipe_generation")
    jobs.mirror(s3, bucket, job, "Job processing failed" if status == "failed" else None)
    return {"job_id": job_id, "status": status, "stage": job["stage"]}
