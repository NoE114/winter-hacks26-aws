"""Tools for Developer 3: transcript parsing and S3 retrieval.

Handles:
- Parsing Amazon Transcribe-compatible transcript JSON (also Faster Whisper
  compatible) with word-level timestamps. The merged transcript written by
  `backend/api/workflow.py` uses `results.items[].start_time/end_time` and
  `alternatives[].content`.
- Retrieving the source video (`uploads/{job_id}.mp4|webm`) and transcript
  (`transcripts/{job_id}.json`) from S3.
"""

import json
import logging
import os
from typing import Any

import boto3
from botocore.exceptions import ClientError

logger = logging.getLogger(__name__)


def _s3_client():
    return boto3.client("s3", region_name=os.environ.get("AWS_REGION"))


def get_s3_object(bucket: str, key: str) -> bytes:
    """Retrieve raw bytes of an S3 object. Raises ClientError on failure."""
    with _s3_client().get_object(Bucket=bucket, Key=key)["Body"] as body:
        return body.read()


def get_transcript(bucket: str, job_id: str) -> dict[str, Any]:
    """Fetch and parse the transcript JSON for a job from `transcripts/{job_id}.json`."""
    key = f"transcripts/{job_id}.json"
    raw = get_s3_object(bucket, key)
    return json.loads(raw)


def get_video(bucket: str, job_id: str) -> tuple[bytes, str]:
    """Fetch the source video bytes from `uploads/{job_id}.mp4` or `.webm`.

    Returns (bytes, extension). Raises ClientError if neither exists.
    """
    last_error: Exception | None = None
    for ext in ("mp4", "webm"):
        key = f"uploads/{job_id}.{ext}"
        try:
            return get_s3_object(bucket, key), ext
        except ClientError as exc:
            last_error = exc
            if exc.response["Error"]["Code"] not in ("404", "NoSuchKey"):
                raise
    raise last_error or ClientError(  # type: ignore[arg-type]
        {"Error": {"Code": "NoSuchKey", "Message": f"uploads/{job_id}.mp4|webm"}},
        "GetObject",
    )


def parse_transcribe_words(transcript: dict[str, Any]) -> list[dict[str, Any]]:
    """Parse word-level timestamps from a Transcribe-compatible transcript.

    Supports the merged transcript written by backend/api/workflow.py:
        {"results": {"items": [{"type": "pronunciation",
                                "start_time": "...", "end_time": "...",
                                "alternatives": [{"content": "..."}]}]}}
    and Faster Whisper-style word segments:
        {"segments": [{"words": [{"word": "...", "start": 1.0, "end": 1.5]}]}}

    Returns a list of dicts: {word, start_seconds, end_seconds, confidence}.
    """
    words: list[dict[str, Any]] = []

    if "segments" in transcript:
        for segment in transcript["segments"]:
            for w in segment.get("words", []):
                words.append(
                    {
                        "word": w.get("word", ""),
                        "start_seconds": float(w.get("start", 0.0)),
                        "end_seconds": float(w.get("end", 0.0)),
                        "confidence": w.get("confidence"),
                    }
                )
        return words

    items = transcript.get("results", {}).get("items", [])
    for item in items:
        if item.get("type") != "pronunciation":
            continue
        alternatives = item.get("alternatives", [])
        if not alternatives:
            continue
        content = alternatives[0].get("content", "")
        start = item.get("start_time")
        end = item.get("end_time")
        if start is None or end is None:
            continue
        words.append(
            {
                "word": content,
                "start_seconds": float(start),
                "end_seconds": float(end),
                "confidence": alternatives[0].get("confidence"),
            }
        )

    return words


def get_full_transcript(transcript: dict[str, Any]) -> str:
    """Return the full plain-text transcript string."""
    if "results" in transcript:
        transcripts = transcript["results"].get("transcripts", [])
        if transcripts:
            return transcripts[0].get("transcript", "")
    if "text" in transcript:
        return transcript["text"]
    return " ".join(w["word"] for w in parse_transcribe_words(transcript))


def s3_object_exists(bucket: str, key: str) -> bool:
    """Check whether an S3 object exists (used for duplicate-processing guard)."""
    try:
        _s3_client().head_object(Bucket=bucket, Key=key)
        return True
    except ClientError as exc:
        if exc.response["Error"]["Code"] in ("404", "NoSuchKey"):
            return False
        raise


def put_s3_json(bucket: str, key: str, payload: dict[str, Any], *, if_none_match: bool = False) -> None:
    """Upload a JSON-serializable payload to S3.

    When if_none_match is true, uses IfNoneMatch="*" so a retry never
    overwrites an already-written artifact (idempotent duplicate guard).
    """
    kwargs: dict[str, Any] = {
        "Bucket": bucket,
        "Key": key,
        "Body": json.dumps(payload, default=str).encode("utf-8"),
        "ContentType": "application/json",
    }
    if if_none_match:
        kwargs["IfNoneMatch"] = "*"
    _s3_client().put_object(**kwargs)
