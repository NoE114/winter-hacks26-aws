"""Tests for transcript parsing and S3 retrieval tools."""

import json

from ai import tools


class _FakeBody:
    def __init__(self, data: bytes):
        self._data = data

    def read(self):
        return self._data


def test_parse_transcribe_words_merged_format():
    transcript = {
        "job_id": "j1",
        "results": {
            "language_code": "hi",
            "transcripts": [{"transcript": "namaste ghee"}],
            "items": [
                {"type": "pronunciation", "start_time": "1.0", "end_time": "2.0",
                 "alternatives": [{"content": "namaste"}]},
                {"type": "pronunciation", "start_time": "2.1", "end_time": "3.0",
                 "alternatives": [{"content": "ghee"}]},
                {"type": "punctuation", "start_time": "3.0", "end_time": "3.1",
                 "alternatives": [{"content": "."}]},
            ],
        },
    }
    words = tools.parse_transcribe_words(transcript)
    assert [w["word"] for w in words] == ["namaste", "ghee"]
    assert words[0]["start_seconds"] == 1.0
    assert words[0]["end_seconds"] == 2.0


def test_parse_transcribe_words_faster_whisper_format():
    transcript = {
        "segments": [
            {
                "words": [
                    {"word": "Thoda", "start": 0.0, "end": 0.4, "confidence": 0.9},
                    {"word": "sa", "start": 0.5, "end": 0.8, "confidence": 0.9},
                ]
            }
        ]
    }
    words = tools.parse_transcribe_words(transcript)
    assert [w["word"] for w in words] == ["Thoda", "sa"]
    assert words[0]["confidence"] == 0.9


def test_get_full_transcript_merged_format():
    transcript = {
        "results": {"transcripts": [{"transcript": "namaste ghee."}]}
    }
    assert tools.get_full_transcript(transcript) == "namaste ghee."


def test_get_transcript_and_get_video(env):
    s3 = env["s3"]
    job_id = env["job_id"]
    transcript_json = json.dumps({"results": {"transcripts": [{"transcript": "hi"}]}}).encode()
    s3.put_object(Bucket="test-videos", Key=f"transcripts/{job_id}.json", Body=transcript_json)
    s3.put_object(Bucket="test-videos", Key=f"uploads/{job_id}.mp4", Body=b"fake-video-bytes")

    tr = tools.get_transcript("test-videos", job_id)
    assert tr["results"]["transcripts"][0]["transcript"] == "hi"

    video, ext = tools.get_video("test-videos", job_id)
    assert video == b"fake-video-bytes"
    assert ext == "mp4"


def test_get_video_webm_fallback(env):
    s3 = env["s3"]
    job_id = env["job_id"]
    s3.put_object(Bucket="test-videos", Key=f"uploads/{job_id}.webm", Body=b"webm-bytes")

    video, ext = tools.get_video("test-videos", job_id)
    assert video == b"webm-bytes"
    assert ext == "webm"


def test_put_and_exists(env):
    s3 = env["s3"]
    bucket = "test-videos"
    tools.put_s3_json(bucket, "recipes/j1.json", {"job_id": "j1"})
    assert tools.s3_object_exists(bucket, "recipes/j1.json") is True
    assert tools.s3_object_exists(bucket, "recipes/missing.json") is False
    obj = s3.get_object(Bucket=bucket, Key="recipes/j1.json")["Body"].read()
    assert json.loads(obj)["job_id"] == "j1"
