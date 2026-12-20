"""Bedrock Nova video analysis for cooking cues."""

import json
import os

from botocore.config import Config
from strands import Agent
from strands.models import BedrockModel

# Candidate Nova models supporting video input. Developer 2 verifies model access
# in the selected region; the first listed is used by default.
PROFILE = "apac.amazon.nova-pro-v1:0"


def video_analysis_tool(bucket: str, key: str) -> dict:
    """Let Nova read the reserved object directly, including videos over 25 MB."""
    return {"video": {
        "format": key.rsplit(".", 1)[1],
        "source": {"location": {"type": "s3", "uri": f"s3://{bucket}/{key}"}},
    }}


def analyze_video(prompt: str, video: dict, evidence: str) -> dict:
    model = BedrockModel(
        model_id=PROFILE, region_name=os.environ["AWS_REGION"], streaming=False,
        temperature=0, max_tokens=5000,
        boto_client_config=Config(read_timeout=300, retries={"total_max_attempts": 1}),
    )
    agent = Agent(model=model, system_prompt=prompt, callback_handler=None)
    result = agent([video, {"text": evidence}])
    if result.stop_reason != "end_turn":
        raise ValueError("Incomplete model response")
    return json.loads(str(result))
