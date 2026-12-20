"""Shared moto fixtures for Developer 3 tests.

Mirrors backend/tests/conftest.py: mocked S3 + DynamoDB under moto, with the
JOB_TABLE and VIDEO_BUCKET env vars the handler reads.
"""

import boto3
import pytest
from moto import mock_aws

JOB_ID = "00000000-0000-4000-8000-000000000000"
ARN = "arn:aws:states:ap-south-1:123456789012:execution:test:" + JOB_ID
EVENT = {
    "detail": {
        "name": JOB_ID,
        "executionArn": ARN,
        "status": "SUCCEEDED",
        "stateMachineArn": "arn:aws:states:ap-south-1:123456789012:stateMachine:test",
    }
}


@pytest.fixture
def env(monkeypatch):
    for key, value in {
        "AWS_DEFAULT_REGION": "ap-south-1",
        "AWS_REGION": "ap-south-1",
        "JOB_TABLE": "guest-jobs",
        "VIDEO_BUCKET": "test-videos",
    }.items():
        monkeypatch.setenv(key, str(value))
    with mock_aws():
        s3 = boto3.client("s3", region_name="ap-south-1")
        s3.create_bucket(
            Bucket="test-videos",
            CreateBucketConfiguration={"LocationConstraint": "ap-south-1"},
        )
        ddb = boto3.resource("dynamodb", region_name="ap-south-1")
        table = ddb.create_table(
            TableName="guest-jobs",
            KeySchema=[{"AttributeName": "pk", "KeyType": "HASH"}],
            AttributeDefinitions=[{"AttributeName": "pk", "AttributeType": "S"}],
            BillingMode="PAY_PER_REQUEST",
        )
        yield {"s3": s3, "table": table, "job_id": JOB_ID, "arn": ARN, "event": EVENT}
