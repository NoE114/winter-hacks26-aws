"""Tests for the recipe-generation Lambda handler (moto-backed)."""

import json
from time import time
from uuid import uuid4

import pytest
from botocore.client import BaseClient

from ai import handler


def _put_job(table, s3, job_id, arn, ext="mp4", lock_pk="lock#browser"):
    now = int(time())
    table.put_item(Item={
        "pk": "job#" + job_id, "job_id": job_id, "execution_arn": arn,
        "status": "processing", "stage": "video_analysis",
        "object_etag": "source", "samples": 160000,
        "deadline": now + 600, "ttl": now + 3600,
        "lock_pk": lock_pk, "key": f"uploads/{job_id}.{ext}",
    })
    table.put_item(Item={"pk": lock_pk, "job_id": job_id, "ttl": now + 3600})
    transcript = {
        "jobName": "andaaz-" + job_id, "status": "COMPLETED",
        "results": {"items": [
            {"type": "pronunciation", "start_time": "1.0", "end_time": "2.0",
             "alternatives": [{"content": "थोड़ा सा ghee"}]},
        ]},
    }
    s3.put_object(Bucket="test-videos", Key=f"transcripts/{job_id}.json",
                  Body=json.dumps(transcript).encode())
    s3.put_object(Bucket="test-videos", Key=f"uploads/{job_id}.{ext}", Body=b"video-bytes")
    s3.put_object(Bucket="test-videos", Key=f"status/{job_id}.json", Body=b'{"status":"processing"}')


def _read(s3, key):
    with s3.get_object(Bucket="test-videos", Key=key)["Body"] as stream:
        return json.load(stream)


def test_handler_ignores_non_success(env):
    table = env["table"]
    s3 = env["s3"]
    job_id = str(uuid4())
    arn = "arn:aws:states:ap-south-1:123456789012:execution:test:" + job_id
    _put_job(table, s3, job_id, arn)
    result = handler.handler(
        {"detail": dict(env["event"], name=job_id, executionArn=arn, status="FAILED")},
        None,
    )
    assert result["status"] == "ignored"


@pytest.mark.parametrize("ext", ["mp4", "webm"])
def test_handler_writes_recipe_and_completes_job(env, monkeypatch, ext):
    table = env["table"]
    s3 = env["s3"]
    job_id = env["job_id"]
    arn = env["arn"]
    _put_job(table, s3, job_id, arn, ext)

    from ai.schemas import Ingredient, Recipe, Step
    fake_recipe = Recipe(
        job_id=job_id,
        title="Test Recipe",
        ingredients=[Ingredient(name="ghee", quantity="1 tsp", measurement_status="stated")],
        steps=[Step(step=1, instruction="Add ghee", start_seconds=1.0, end_seconds=2.0)],
    )
    calls = []
    original = BaseClient._make_api_call

    def invoke(client, operation, params):
        if client.meta.service_model.service_name != "bedrock-runtime":
            return original(client, operation, params)
        calls.append((operation, params))
        output = fake_recipe.model_dump(exclude={"job_id"})
        output["analysis"] = {"timestamped_observations": [
            {"start_seconds": 1, "end_seconds": 2, "observation": "spoonful of ghee"},
        ]}
        return {
            "output": {"message": {"role": "assistant", "content": [{"text": json.dumps(output)}]}},
            "stopReason": "end_turn", "usage": {"inputTokens": 1, "outputTokens": 2, "totalTokens": 3},
            "metrics": {"latencyMs": 5},
        }

    monkeypatch.setattr(BaseClient, "_make_api_call", invoke)

    result = handler.handler(env["event"], None)
    assert result["status"] == "completed"
    assert result["stage"] == "recipe_generation"
    assert handler.handler(env["event"], None)["status"] == "ignored"
    [(operation, request)] = calls
    assert operation == "Converse"
    assert request["modelId"] == "apac.amazon.nova-pro-v1:0"
    video, speech = request["messages"][0]["content"]
    assert video["video"]["source"]["s3Location"]["uri"] == f"s3://test-videos/uploads/{job_id}.{ext}"
    assert video["video"]["format"] == ext
    assert json.loads(speech["text"])["words"][0]["word"] == "थोड़ा सा ghee"

    job = table.get_item(Key={"pk": "job#" + job_id}, ConsistentRead=True)["Item"]
    assert job["status"] == "completed"
    assert job["stage"] == "recipe_generation"
    assert "completed_at" in job

    # Lock deleted.
    lock = table.get_item(Key={"pk": "lock#browser"}, ConsistentRead=True).get("Item")
    assert lock is None

    # S3 artifacts.
    recipe = _read(s3, f"recipes/{job_id}.json")
    assert recipe["job_id"] == job_id
    assert recipe["title"] == "Test Recipe"
    assert _read(s3, f"status/{job_id}.json")["status"] == "completed"
    assert _read(s3, f"analysis/{job_id}.json")["job_id"] == job_id


def test_handler_duplicate_is_safe(env, monkeypatch):
    table = env["table"]
    s3 = env["s3"]
    job_id = env["job_id"]
    arn = env["arn"]
    _put_job(table, s3, job_id, arn)
    # Pre-write the recipe to simulate a completed duplicate.
    table.update_item(Key={"pk": "job#" + job_id}, UpdateExpression="SET #s=:s",
                      ExpressionAttributeNames={"#s": "stage"},
                      ExpressionAttributeValues={":s": "recipe_generation"})
    s3.put_object(
        Bucket="test-videos", Key=f"recipes/{job_id}.json",
        Body=json.dumps({"job_id": job_id, "title": "Ghee", "ingredients": [], "steps": [
            {"step": 1, "instruction": "Heat", "start_seconds": 0, "end_seconds": 1},
        ]}).encode(),
        IfNoneMatch="*",
    )

    result = handler.handler(env["event"], None)
    assert result["status"] == "completed"
    assert handler.handler(env["event"], None)["status"] == "ignored"

    # Job should remain untouched (already completed path).
    job = table.get_item(Key={"pk": "job#" + job_id}, ConsistentRead=True)["Item"]
    assert job["status"] == "completed"


def test_failed_model_releases_lock(env, monkeypatch, caplog):
    _put_job(env["table"], env["s3"], env["job_id"], env["arn"])

    def fail(*args):
        raise ValueError("private transcript")

    monkeypatch.setattr(handler, "generate_recipe", fail)
    assert handler.handler(env["event"], None)["status"] == "failed"
    assert not env["table"].get_item(Key={"pk": "lock#browser"}).get("Item")
    status = _read(env["s3"], f"status/{env['job_id']}.json")
    assert status["error"] == "Job processing failed"
    assert "private transcript" not in caplog.text


def test_handler_stale_event_ignored(env):
    table = env["table"]
    s3 = env["s3"]
    job_id = env["job_id"]
    # Wrong execution ARN -> stale/ignored.
    _put_job(table, s3, job_id, "arn:aws:states:ap-south-1:123456789012:execution:test:other")
    result = handler.handler(env["event"], None)
    assert result["status"] == "ignored"
    # No recipe written.
    from ai.tools import s3_object_exists
    assert s3_object_exists("test-videos", f"recipes/{job_id}.json") is False
