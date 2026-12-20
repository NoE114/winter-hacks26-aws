# winter-hacks26-aws (Andaaz Se)

An AWS-powered application that transforms traditional cooking videos into beginner-friendly recipes by combining spoken instructions, gestures, ingredient measurements, and visual cooking cues.

## System Architecture

```mermaid
flowchart TD
    subgraph FE["Developer 1 - Frontend"]
        HOST["AWS Amplify Hosting"]
        UI["React + Vite Application"]
        HOST --> UI
    end

    subgraph BE["Developer 2 - Backend and Cloud"]
        API["Amazon API Gateway"]
        L1["Lambda: API Handler"]
        DDB[("Amazon DynamoDB<br/>Guest Quotas and Job State")]
        S3[("Private Amazon S3 Bucket")]
        D["Lambda: Dispatcher"]
        EB["Amazon EventBridge"]
        CW["Amazon CloudWatch"]

        subgraph SF["AWS Step Functions - Standard Workflow"]
            P["Lambda: PrepareMedia"]
            MAP["Inline Map<br/>Maximum Concurrency: 5"]
            W["Lambda: TranscriptionWorker"]
            M["Lambda: MergeTranscript"]
            F["Lambda: Finalize"]

            P --> MAP
            MAP -->|"Parallel audio chunks"| W
            W -->|"All chunks completed"| M
            M --> F
        end

        API --> L1

        L1 -->|"Atomic quotas and job reservation"| DDB
        L1 -->|"Presigned URLs and artifact retrieval"| S3

        S3 -->|"Object created in uploads prefix"| D
        D -->|"Claim uploaded object"| DDB
        D -->|"Start execution using job ID"| P

        P -->|"Execution lease and manifest"| DDB
        P -->|"16 kHz mono FLAC chunks"| S3

        S3 -->|"Read audio chunks"| W
        W -->|"Save individual chunk transcripts"| S3

        S3 -->|"Read chunk transcripts"| M
        M -->|"Save merged timestamped transcript"| S3

        F -->|"Update job state and manage lease"| DDB
        F -->|"Save status JSON"| S3

        SF -->|"Execution status events"| EB
        EB -->|"Failed, aborted or timed out"| F

        L1 -.-> CW
        D -.-> CW
        P -.-> CW
        W -.-> CW
        M -.-> CW
        F -.-> CW
    end

    subgraph NEW["New local code - not deployed by default"]
        MOCK["Lambda: Mock Recipe Writer<br/>disabled by default"]
    end

    subgraph AI["Developer 3 - planned AI, not implemented here"]
        L3["Lambda: Generate Recipe"]
        AG["Strands Agent"]
        BR["Amazon Bedrock - Nova"]

        L3 --> AG
        AG -->|"Video analysis and recipe reasoning"| BR
        BR -->|"Visual observations and model response"| AG
        AG -->|"Structured recipe"| L3
    end

    UI -->|"Request upload URL, poll status, fetch recipe"| API
    API -->|"Upload credentials, status and recipe"| UI
    UI -->|"Direct presigned video upload"| S3

    EB -->|"SUCCEEDED - rule disabled by default"| MOCK
    MOCK -->|"Mock recipe and status JSON"| S3
    MOCK -->|"completed / recipe_generation"| DDB

    EB -.->|"Successful transcription - Phase 6"| L3
    S3 -.->|"Original video and timestamped transcript"| L3
    L3 -.->|"Save generated recipe and status JSON"| S3
    L3 -.->|"Update final job state"| DDB
    L3 -.-> CW

    classDef frontend fill:#dbeafe,stroke:#2563eb,color:#172554
    classDef compute fill:#ffedd5,stroke:#ea580c,color:#431407
    classDef storage fill:#dcfce7,stroke:#16a34a,color:#052e16
    classDef orchestration fill:#fce7f3,stroke:#db2777,color:#500724
    classDef monitoring fill:#f3f4f6,stroke:#6b7280,color:#111827
    classDef planned fill:#ede9fe,stroke:#7c3aed,color:#2e1065,stroke-dasharray:5 5
    classDef new fill:#fff7ed,stroke:#f97316,color:#7c2d12,stroke-dasharray:5 5

    class HOST,UI frontend
    class API,L1,D,P,W,M,F compute
    class DDB,S3 storage
    class MAP,EB orchestration
    class CW monitoring
    class MOCK new
    class L3,AG,BR planned
```

Solid nodes are in the deployed stack. Dashed orange nodes are new local code, not deployed by default. Dotted purple nodes are Developer 3 AI code (deploy-gated by `EnableAiRecipe=false`; live Bedrock call needs approval/access).

Guest flow: browser generates UUID v4 and sends `POST /upload` with upload metadata. API validates request, reads source IP from API Gateway request context, hashes IP with a Secrets Manager key, reserves quota atomically in DynamoDB (3/IP/day, 3/browser/day, 50/global/day IST, 1 active browser job), writes pending status to S3, and returns a per-job bearer token plus presigned S3 PUT URL. Browser uploads directly to S3 with signed `Content-Type`, `Content-Length`, and `If-None-Match: *`. S3 `ObjectCreated:Put` triggers Dispatcher. Dispatcher claims the exact object and starts one Standard execution named `job_id`. PrepareMedia streams the video through PyAV, validates media, writes overlapping 16 kHz mono FLAC chunks, then Step Functions fans out bounded Inline Map chunk transcription. MergeTranscript shifts local word times to video time, splits overlap at each midpoint, removes duplicates, and writes one `transcripts/{job_id}.json`. Finalize moves the job to `processing/video_analysis` or releases the lease on failure. A disabled-by-default EventBridge rule can hand the Step Functions `SUCCEEDED` event to a mock recipe Lambda. Frontend polls status/recipe with `Authorization: Bearer <job_token>`.

No separately configured CloudFront distribution, EC2 instance, database, or custom model training is required. Amplify Hosting uses managed CDN infrastructure; if account restrictions prevent deployment, serve the small demo frontend through API Gateway and Lambda instead.

## Technology Stack

| Domain | Technologies |
| --- | --- |
| Frontend | React, Vite, TypeScript, Tailwind CSS, Amplify Hosting |
| Backend | Python, Boto3, Lambda, API Gateway, S3, Faster Whisper |
| Event processing | S3 notifications, EventBridge (Phase 6) |
| AI | Strands Agents SDK, Amazon Bedrock (Nova), Pydantic |
| Infrastructure | AWS SAM, IAM, CloudWatch, ECR (container image) |

## Developer 1 — Frontend & UI/UX

**Owner:** [MAXxDEVIL](https://github.com/MAXxDEVIL)  
**Directories:** `frontend/`

- [x] Initialize React + Vite + TypeScript project and styling. (rebuilt: tokens.css, Poppins, clean palette)
- [x] Design video upload, processing, and recipe result screens. (HomePage, UploadPage, JobPage)
- [x] Implement browser camera recording or video file upload; ensure a supported media format such as MP4 is accepted. (UploadPage: recording + file upload, MP4/MOV/WebM)
- [x] Request a presigned S3 upload URL from the backend. (client.ts presignUpload; needs live API to verify end-to-end)
- [x] Upload video directly to S3 with upload progress and error handling. (UploadPage: uploadToSignedUrl + Progress + error alerts; needs live API to verify end-to-end)
- [x] Poll the job status API and display processing stages. (JobPage: 2s polling, stage indicator)
- [x] Fetch and render the generated recipe, ingredients, instructions, and visual cooking cues. (JobPage recipe card)
- [x] Implement clickable timestamps that seek to the relevant video segment. (JobPage: Jump to step timestamp)
- [x] Allow local editing of uncertain ingredient measurements. (JobPage: localStorage quantity/unit edits)
- [x] Implement responsive layouts and loading, failure, and retry states. (mobile-first max-w-[720px], skeletons, retry buttons)
- [x] Test against mock API responses and integrate the real backend. (26 vitest pass; real backend needs VITE_API_BASE_URL)
- [ ] Deploy the frontend and verify the full user flow. (needs live AWS + Amplify/hosting)

**Deliverable:** A responsive web application that accepts a cooking video and displays an editable, timestamp-linked recipe.

## Developer 2 — Backend & AWS Cloud Infrastructure

**Owner:** [blezecon](https://github.com/blezecon)
**Directories:** `backend/`, `infrastructure/`

- [x] Select an AWS region with required Lambda and ECR support. Bedrock access remains Developer 3's check.
- [x] Create AWS SAM infrastructure template.
- [x] Configure a private S3 bucket, CORS, lifecycle rules, and least-privilege IAM permissions.
- [x] Implement API Gateway routes and API-handler Lambda.
- [x] Generate unique job IDs and short-lived presigned upload URLs.
- [x] Validate upload metadata and enforce demo limits (600 s upload, 1200 s recording, 300 MB).
- [x] Implement S3-based job status and recipe retrieval, including presigned playback URLs.
- [x] Configure S3 object-created notifications filtered to `uploads/`.
- [x] Implement containerized Faster Whisper transcription Lambda (S3 trigger, local model, word timestamps).
- [x] Configure transcription settings (`small`, multilingual, `hi` default, CPU/int8, VAD, word timestamps) and write Transcribe-compatible transcript JSON to S3.
- [x] Add a local real-Hindi-MP4 integration test, skipped unless `HINDI_MP4` is set.
- [x] Configure EventBridge rules for completed and failed transcription jobs. Completed rule stays disabled by default.
- [x] Deploy-gated AI Lambda (D3 code) + IAM/memory/timeout wired in SAM; deploy/live Bedrock still needs approval/access.
- [x] Handle failed jobs, duplicate events, retries, and status updates.
- [x] Configure CloudWatch logs, structured stage metrics, alarms, and restricted demo APIs.
- [x] Build/push the Lambda container image to ECR and safely replace the ZIP-based transcription Lambda.
- [x] Deploy this revision. API base URL is unchanged and ready to share with Developer 1.
- [x] Test the local upload-to-transcription pipeline with a mock recipe generator; live AWS run still needs approval.

**Deliverable:** A deployed serverless backend that handles uploads, transcription, orchestration, status tracking, and recipe retrieval.

## Developer 3 — AI & Multimodal Processing

**Owner:** [NoE114](https://github.com/NoE114)
**Directories:** `ai/`

- [x] Set up Strands Agents SDK, Boto3, and Pydantic dependencies.
- [x] Verify access to a Bedrock Nova model supporting video input in the selected region. (model ids resolved in ai/video_analysis.py; live verification needs AWS credentials)
- [x] Implement parsing of Transcribe-compatible transcript JSON word-level timestamps (from Faster Whisper).
- [x] Implement retrieval of the source video and transcript from S3.
- [x] Implement Bedrock video analysis for actions, gestures, utensils, ingredients, and cooking cues. (live Bedrock call needs AWS)
- [x] Align visual observations with spoken instructions using timestamps.
- [x] Resolve expressions such as “thoda sa” using visible evidence where possible.
- [x] Explicitly label uncertain measurements; do not invent quantities or visual observations.
- [x] Implement a single Strands Agent with transcript and video-analysis tools.
- [x] Design prompts for beginner-friendly, ordered recipe generation.
- [x] Define and validate structured recipe output using Pydantic.
- [x] Implement recipe-generation Lambda handler and save validated results to S3.
- [x] Update status on success or failure and avoid unnecessary duplicate processing.
- [ ] Test Hindi/Hinglish commentary and gesture alignment using sample cooking videos. (unit-tested; end-to-end needs sample videos + AWS)
- [ ] Measure processing latency and optimize model calls where practical. (latency recorded in handler; needs live run)

**Deliverable:** An AI pipeline that generates accurate, timestamped recipes combining speech and visual cooking evidence.

## Phase 5.5 — Guest Access, Quotas, Backend Security

### Guest upload flow (frontend contract)
1. Generate `browser_id = crypto.randomUUID()` once; store in localStorage.
2. For each submit, generate a new `idempotency_key` UUID v4.
3. `POST /upload` JSON:
```json
{
  "filename": "recipe.mp4",
  "content_type": "video/mp4",
  "size_bytes": 125000000,
  "duration_seconds": 540,
  "browser_id": "uuid-v4",
  "source": "upload",
  "idempotency_key": "uuid-v4"
}
```
`source`: `upload` (existing video, max 10 minutes) or `recording` (live recording, max 20 minutes).
4. Success `200`:
```json
{
  "job_id": "uuid",
  "job_token": "64-hex-secret",
  "upload_url": "presigned-s3-put-url",
  "content_type": "video/mp4",
  "expires_in": 900,
  "remaining_daily_uploads": 2
}
```
5. Upload file bytes directly to `upload_url` with HTTP `PUT`. Send the exact headers signed in the URL (`Content-Type`, `Content-Length`, `If-None-Match: *`). Do not send Authorization.
6. Poll `GET /status/{job_id}` and fetch `GET /recipe/{job_id}` with `Authorization: Bearer <job_token>`.

Quota/concurrency errors return `429`:
```json
{"error":"Daily quota exhausted","restriction":"ip|browser|global","retry_at":1734048000}
{"error":"Active job","restriction":"active_job","retry_at":1734000900}
```
Idempotent retry with same `idempotency_key` + same payload returns original pending job/token/URL. Different payload with same key returns `409`.

### API endpoints

| Method | Endpoint | Auth | Purpose |
| --- | --- | --- | --- |
| POST | `/upload` | none (guest quota) | Reserve quota, create job, return presigned PUT URL + job token |
| GET | `/status/{job_id}` | `Bearer <job_token>` | Job status/stage |
| GET | `/recipe/{job_id}` | `Bearer <job_token>` | Recipe + short-lived presigned playback URL |
| GET | `/health` | none | Health check |

Status values: `pending`, `processing`, `completed`, `failed`, `expired`. Processing stages: `upload`, `transcription`, `video_analysis`, `recipe_generation`. Failures/expiry return safe error text.

### DynamoDB (`GuestJobs`, on-demand, SSE, TTL enabled)
Partition key: `pk` (S). No GSIs.

| Item | pk | Purpose | TTL |
|---|---|---|---|
| Quota counter | `day#YYYY-MM-DD#ip#<hmac>` / `...#browser#<uuid>` / `...#global` | Atomic daily used_slots | next IST midnight + 1 day |
| Active lock | `lock#<browser_id>` | One active job/browser | upload/claim deadline |
| Request | `request#<hmac(idempotency_key)>` | Idempotent upload replay/conflict | job retention |
| Job | `job#<job_id>` | Job auth/state/object identity | job retention |

Job fields: `job_id,key,size_bytes,content_type,duration,source,status,stage,deadline,ttl,token_hash,object_etag,lock_pk,nonce`.
Access patterns: GetItem by pk (status/auth/request/lock), TransactWriteItems for reserve/replay-safe create, conditional Update/Delete for worker claim and terminal release. TTL is cleanup only; code checks `deadline`/`ttl` explicitly.

### Security/validation
- No shared upload bearer token, no Cognito/accounts.
- Source IP from API Gateway `requestContext.http.sourceIp` only; IPv4-mapped IPv6 normalized; stored as HMAC-SHA256 (Secrets Manager key), not raw.
- Browser UUID is abuse-control only, never job authorization.
- Job token: 256-bit random, returned once; only SHA-256 hash stored; constant-time compare.
- Quotas enforced atomically with DynamoDB conditional transactions; rejected quota does not increment others.
- Upload URL: presigned S3 PUT, signed `Content-Type`, `Content-Length`, `If-None-Match: *`; bucket policy denies upload without `If-None-Match`. Private bucket, no public access.
- Worker validates S3 object size/type/etag, magic bytes, stream shape, duration, audio presence via PyAV; rejects mismatch/corrupt/oversized media before Whisper.
- Duplicate S3 events/retries safe: conditional DynamoDB claim + terminal transition keyed by object ETag; transcript/status writes guarded.
- No secrets/tokens/auth headers logged; 500 responses generic; no-store responses.

### Limits (defaults, configurable in SAM)
- Daily quotas: 3/IP, 3/browser, 50/global (IST calendar day).
- Max upload size: 300 MB (`MaxVideoBytes`, hard-capped at 300000000).
- Upload duration: 10 minutes (`UploadVideoSeconds`, hard-capped at 600s).
- Recording duration: 20 minutes (`RecordingSeconds`, hard-capped at 1200s).
- Effective processing ceiling: `MaxVideoSeconds` default 1200s. `AllowRecordingTests=true` keeps the 20-minute recording path enabled.
- Upload reservation: 900s. Worker claim lease: 960s. Job record retention: 7 days.

Supported formats: MP4 and WebM (vp8/vp9/av1 + opus/vorbis). Source (`upload` vs `recording`) is client-declared; backend enforces declared source limit and absolute ceilings, not provenance.

### Frontend notes
- Send exact PUT headers signed by backend. On 403 from S3, request may be expired or headers mismatched.
- Do not expose job token in URLs/logs. Keep token in memory/session storage as needed for current job.
- Video compression and live recording are frontend responsibilities (720p/24fps/1.5Mbps video + 96kbps audio target for recordings).

### Recipe schema example

```json
{
  "job_id": "abc123",
  "title": "Dadi's Gajar Ka Halwa",
  "ingredients": [
    {
      "name": "Ghee",
      "quantity": "1 teaspoon",
      "measurement_status": "estimated"
    }
  ],
  "steps": [
    {
      "step": 1,
      "instruction": "Add approximately one teaspoon of ghee to the pan.",
      "visual_cue": "A small spoon of ghee is added.",
      "start_seconds": 42.5,
      "end_seconds": 46.8,
      "needs_confirmation": true
    }
  ]
}
```

This is illustrative data, not a verified recipe. Measurements may be `stated`, `estimated`, or `unknown`. An unknown quantity may be `null`. Return a short-lived `playback_url` alongside the recipe at request time rather than storing an expiring URL in the recipe JSON.

### S3 object layout

```text
uploads/{job_id}.mp4
chunks/{job_id}/{job_id}/{index}.flac          # 1-day lifecycle expiry
chunk-transcripts/{job_id}/{job_id}/{index}.json  # 1-day lifecycle expiry
transcripts/{job_id}.json
analysis/{job_id}.json
recipes/{job_id}.json
status/{job_id}.json
```

## Phase 5.6 — Parallel Serverless Transcription

### Phase 5.6–5.9 checklist

- [x] **5.6** Dispatcher + Standard Step Functions, bounded chunk fan-out, deterministic merge, silent-media handling, duration checks, local media proofs, live probe.
- [x] **5.7** Quota bypass regression matrix, failure/lock recovery, content-type mismatch rejection, duplicate terminal events, safe logging.
- [x] **5.8** Structured stage logs, CloudWatch alarms, read-only timing observations, ap-south-1 price model, live benchmark output.
- [x] **5.9** Disabled success handoff, mock recipe writer, recipe/status contract tests, D3 permission and module handoff notes.

Implementation, local verification, and deploy are complete. Live transcription with this build remains pending approval.

### Architecture and workflow

S3 `ObjectCreated:Put` now invokes `Dispatcher`, not the transcription worker. Dispatcher validates the event and object identity, claims the pending job in DynamoDB, stores the derived Standard execution ARN, and starts one execution named `job_id`. Replayed events reuse the same name and input; `ExecutionAlreadyExists` is treated as success.

The Standard state machine is `Prepare -> Chunks (Inline Map) -> Merge -> Finalize`. `RecordFailure -> Failed` handles caught failures. `PrepareMedia` and `TranscriptionWorker` share one container image. `ImageConfig.Command: [handler.prepare]` selects preparation; the image default is `handler.chunk_handler`. Preparation uses PyAV only and never loads Whisper. Chunk workers load the packaged Faster Whisper `small` model (`multilingual`, CPU, `int8`, word timestamps).

Preparation streams one frame at a time to a sparse 16 kHz mono PCM temp file, then writes 120 s FLAC chunks with 5 s overlap (`ChunkSeconds`, `OverlapSeconds`). `MapConcurrency` bounds the Inline Map fan-out. No media bytes or full transcripts enter the Step Functions payload; only small chunk manifests and indexes pass between states. S3 lifecycle rules expire `chunks/` and `chunk-transcripts/` after one day. Uploads, final transcripts, and status JSON are untouched.

`MergeTranscript` shifts local word times to global video time, assigns each overlap word by its midpoint, drops duplicates, validates chunk identity and transcript fields, writes `transcripts/{job_id}.json` once, and stores `final_etag`. Finalization then moves the job to `status=processing`, `stage=video_analysis`. It does not mark the job `completed`; Phase 6 owns recipe completion.

Legacy direct-S3 worker code remains in `backend/transcription/handler.py`, but new uploads always use the workflow. Drain old pending jobs before switching the bucket notification.

### DynamoDB orchestration metadata

The existing `GuestJobs` table and `pk` schema are unchanged. Job items gain `execution_arn`, `workflow_deadline`, `samples`, `chunk_seconds`, `overlap_seconds`, `total_chunks`, `completed_chunks`, `chunk_etags`, `done`, `final_etag`, and `failure_code`. `done` is a DynamoDB set; remaining fields are scalar.

All workflow writes are conditional on `execution_arn`, `status=processing`, `stage=transcription`, live `deadline`/`ttl`, and the claimed object ETag. Preparation renews the browser lock once to `min(now + 3900, ttl)`; the state machine times out at 3600 s. New finalizations reserve the browser for at most 900 s after merge. Missing handoff becomes `expired` at that deadline; a new reservation can replace the lock without waiting for TTL deletion. Existing finalized jobs retain their original deadlines. Terminal failure deletes only the requester's lock and writes safe status text.

### API and frontend contract

No routes, auth rules, token format, status values, or stage names changed. Frontend polling of `GET /status/{job_id}` stays identical. A successful transcription ends at `processing/video_analysis`; the UI should keep waiting for the recipe rather than treating it as done.

`MaxVideoSeconds` defaults to 1200. API request validation allows 600 s upload and 1200 s recording. `guest_seconds()` uses the 600 s unverified-source ceiling unless `AllowRecordingTests=true`, which enables the 20-minute recording ceiling. Source remains client-declared; live recording provenance cannot be proven by the backend.

### IAM and security checks

Each function has its own least-privilege policy: Dispatcher starts only the workflow and reads `uploads/*`; Prepare reads uploads/chunks and writes chunks/status; chunk workers read chunks and write chunk transcripts; Merge reads chunk transcripts and writes one final transcript; Finalize updates job/lock items and writes status. DynamoDB access uses `dynamodb:LeadingKeys` conditions. The state machine may invoke only the four workflow Lambdas. Six representative policy shapes passed AWS Access Analyzer with no findings. No EC2, ECS, always-running server, or new database was added.

### Verification performed locally

```text
pytest:        117 passed, 1 skipped
ruff:          All checks passed
sam validate:  valid SAM template (--lint, ap-south-1)
git diff:      no whitespace errors
sam build:     Build Succeeded with rootless Podman
ASL:           ValidateStateMachineDefinition OK, no diagnostics
media proof:   600 s MP4 -> 6 chunks; 1200 s WebM -> 11 chunks; decoded FLAC sample counts asserted
policies:      Access Analyzer findings []
model:         packaged Faster Whisper small reports is_multilingual=True
```

`sam-app` was updated to `UPDATE_COMPLETE` on 2026-12-19 with `EnableMockRecipe=false`; `GET /health` returned `200 {"status":"ok"}`. No live quota-consuming transcription job was run. The stack reports `MaxVideoSeconds=1200`, `UploadVideoSeconds=600`, `RecordingSeconds=1200`, and `AllowRecordingTests=true`; no parameter reset was needed.

### Manual deploy

```bash
cd /home/blezecon/Code/winter-hacks26-aws

.venv/bin/python -m pytest -q --tb=short
.venv/bin/ruff check backend --output-format concise
sam validate -t infrastructure/template.yaml --lint --region ap-south-1
git diff --check
PATH="$PWD/.venv/bin:$PATH" DOCKER_HOST=unix:///run/user/1000/podman/podman.sock \
  sam build -t infrastructure/template.yaml

sam deploy --stack-name sam-app --region ap-south-1 \
  --capabilities CAPABILITY_IAM \
  --parameter-overrides MaxVideoBytes=300000000 \
    UploadVideoSeconds=600 RecordingSeconds=1200 \
    MaxVideoSeconds=1200 AllowRecordingTests=true \
  --image-repositories TranscriptionWorker=994655851575.dkr.ecr.ap-south-1.amazonaws.com/samapp7427b055/transcriptionworkera12cc8e9repo \
  --image-repositories PrepareMedia=994655851575.dkr.ecr.ap-south-1.amazonaws.com/sam-app-transcription
```

Template defaults now match these overrides. Keep `AllowRecordingTests=true` for the 20-minute recording path. Any guest can declare `source=recording`; backend cannot prove live capture.

### Live test commands

Use a stable UUID v4 from your test browser. The operator needs CloudFormation DescribeStacks,
Step Functions DescribeExecution/GetExecutionHistory and GetObject on final transcripts. Never enable HTTP debug logging.
Omit `--live` for local inspection only. Live runs require approval, use real quota and incur charges.
Run separately, after the previous lock releases. Four tests require at least two IST quota days.

```bash
export BROWSER_ID='<existing test browser UUID v4>'
uv run python -m backend.live short.mp4 --live
uv run python -m backend.live multi.mp4 --live
uv run python -m backend.live ten.mp4 --live
uv run python -m backend.live twenty.webm --source recording --live
```

Optional synthetic fixtures (silent; reliability only, no accuracy evidence; deployed pre-change merge rejects all-silent audio):

```bash
for pair in short:30 multi:180 ten:600 twenty:1200; do
  ext=mp4
  if [ "$pair" = twenty:1200 ]; then ext=webm; fi
  ffmpeg -n -f lavfi -i color=s=160x90:r=2 -f lavfi -i anullsrc=r=48000:cl=mono -t "${pair#*:}" "${pair%:*}.$ext"
done
```

### Phase 5.7 — Security and recovery regression

- `AllowRecordingTests=false` restores the 600 s ceiling for client-declared `source=recording`; `true` allows 1200 s. Provenance still cannot be proven.
- Silent media finishes with empty `items` and `segments`; no crash and no fabricated words.
- Decoded duration beyond the source limit, or a container declaring more time than it decodes, is rejected before Whisper loads.
- Dispatch rejects size, content type, ETag, and magic-byte mismatches. Finalize is idempotent for duplicate stop events and deletes only the requester's lock.
- Stale `execution_arn`, expired lease, wrong stage, or wrong ETag stops conditional writes. Caught failures and `FAILED`/`TIMED_OUT`/`ABORTED` events share one terminal path.
- Structured `stage_finished` logs contain `job_id`, `stage`, `execution`, `chunk_index`, `chunk_seconds`, `elapsed_ms`, and `error_type`. No job token, presigned URL, raw IP, or transcript text is logged. Quota rejection logs only `restriction`.

### Phase 5.8 — Benchmark, observability and cost

Read-only Step Functions history supplied four recent successful executions. These are observed timings, not controlled benchmarks.

| Observed run | Wall time | Notes |
| --- | ---: | --- |
| Short upload | 83.685 s | Prepare 7.026 s, worker 69.331 s, merge 2.035 s, finalize 4.907 s |
| Short upload | 85.245 s | Prepare 8.551 s, worker 69.350 s, merge 2.005 s, finalize 4.922 s |
| Short upload | 86.087 s | Prepare 8.640 s, worker 70.086 s, merge 1.920 s, finalize 5.026 s |
| Multi-chunk upload | 369.704 s | Two chunks; one worker took 351.302 s |

One slow chunk dominated the multi-chunk run. A 1200 s recording makes 11 chunks; `MapConcurrency=5` bounds fan-out, and the 3600 s workflow timeout still applies. Full-duration timing is not live-verified.

`backend/live.py` prints only duration, bytes, source, job id, execution status, `workflow_seconds`, `words`, and `real_time_factor`. It never prints job tokens or presigned URLs. Do not enable HTTP debug logging. `requests` 2.32.5 is present in the current `.venv`; the repository has no Python dependency manifest outside Lambda folders.

CloudWatch alarms added to the template: `ExecutionFailures`, `ExecutionTimeouts`, `SlowWorkflow` (45 min maximum), `WorkerErrors`, `WorkerThrottles`, `DispatchErrors`, and `DispatchThrottles`. All use one 300 s period, `notBreaching` for missing data, and no SNS action.

Estimated ap-south-1 on-demand cost, from the AWS Price List API on 2026-12-17. Not a bill: excludes free tier, Developer 3 Bedrock calls, data transfer, retries, log volume above the modeled 1 MB/job, and storage beyond 30 days.

| Declared duration | Estimated per job | 50 jobs/day × 30 days |
| --- | ---: | ---: |
| 30 s | $0.0079 | $0.40 |
| 600 s | $0.0358 | $1.79 |
| 1200 s | $0.0639 | $3.19 |

Assumptions: 3008 MB x86 Lambda at `$0.0000166667`/GB-s, 0.5 MB excess ephemeral storage, `$0.20`/M requests, Step Functions `$0.0000285` per transition, API Gateway `$1.05`/M requests, S3 `$0.025`/GB-month plus `$0.000005`/PUT and `$0.0000004`/GET, DynamoDB on-demand write/read rates, CloudWatch `$0.10`/alarm-month plus `$0.67`/GB ingest and `$0.03`/GB-month storage, ECR `$0.10`/GB-month. Worker time is estimated as `0.2 × duration + 10 s` per chunk plus 90 s per extra chunk.

### Phase 5.9 — Mock handoff and Developer 3 dependencies

`TranscriptionSucceededRule` matches `aws.states` `Step Functions Execution Status Change` events with `status=SUCCEEDED` and this workflow ARN. Its state is `DISABLED` while `EnableMockRecipe=false`. Enable it only with explicit deploy approval. A successful event is the handoff boundary; no fake event is emitted from application code.

`backend/recipe/handler.py` is the disabled mock target. It checks `ENABLE_MOCK_RECIPE=true`, event status, job id, execution ARN, `processing/video_analysis`, and live lease. It reads `transcripts/{job_id}.json`, writes an idempotent mock `recipes/{job_id}.json`, moves DynamoDB to `completed/recipe_generation`, writes `status/{job_id}.json`, and deletes the browser lock. No frame extraction, Bedrock call, or inferred ingredient is involved.

Developer 3 handoff contract:

- Event input: `detail.name` is `job_id`; `detail.executionArn` is the exact stored ARN; `detail.status` is `SUCCEEDED`.
- Inputs: `uploads/{job_id}.mp4|webm` and `transcripts/{job_id}.json` (`results.items[].start_time/end_time`, `alternatives[].content`).
- Outputs: `analysis/{job_id}.json`, `recipes/{job_id}.json`, and `status/{job_id}.json`.
- Recipe object must contain `job_id`, `title`, `ingredients[]`, and `steps[]`; return a fresh playback URL from `GET /recipe/{job_id}`.
- Missing work: `ai/handler.py`, `agent.py`, `tools.py`, `video_analysis.py`, `schemas.py`, and their requirements. No D3 code is present or validated here.
- IAM preparation: D3 needs `s3:GetObject` on `uploads/*` and `transcripts/*`, `s3:PutObject` on `analysis/*`, `recipes/*`, and `status/*`, conditional `dynamodb:GetItem`/`UpdateItem` on `job#*`, conditional `dynamodb:DeleteItem` on `lock#*`, logs, EventBridge invocation permission, and only then the Bedrock model actions D3 proves it needs. None of those Bedrock actions are in this template.

Local integration coverage: disabled writer makes no write, failed events are ignored, success writes recipe/status and releases lock, repeat events stay safe, transcript timestamps validate, and the ASL shape is asserted. Live end-to-end with real media remains pending.

### Deploy, rollback, and troubleshooting

Deploy completed on 2026-12-19 with the manual command above, `EnableMockRecipe=false`, and the existing ECR repositories. The EventBridge rule state and mock Lambda env both read `false`/`DISABLED`. To test the mock handoff later, redeploy with `EnableMockRecipe=true`; this enables the rule and env flag. No live transcription job was run.

Rollback: redeploy this stack with `EnableMockRecipe=false` to disable the mock path. For a bad worker release, redeploy the previous ECR image URI. Do not delete `GuestJobs` or `VideoBucket`; both are retained. CloudFormation rollback is safer than manual resource deletion. Old jobs without `execution_arn` are not resumed.

| Symptom | Check |
| --- | --- |
| `403` on presigned PUT | URL expired or headers differ from `Content-Type`, `Content-Length`, `If-None-Match: *` |
| `Active job` `429` | Browser lock survives until `deadline`; new finalizations cap it at 900 s |
| `Recipe not ready` | Job is still `video_analysis`; only mock/D3 recipe writer writes `recipes/{job_id}.json` (both disabled by default) |
| `failed` status | Read `failure_code` in DynamoDB; status JSON gives safe text only |
| `TIMED_OUT` | `get-execution-history`, then check `stage_finished` durations and slow chunks |
| `ModuleNotFoundError: backend` | Use `uv run python -m pytest -q`; `pytest.ini` sets `pythonpath = .` |
| `sam build` pip failure | Put `.venv/bin` on `PATH` as shown below |

### CloudWatch and Step Functions debugging

```bash
REGION=ap-south-1
STACK=sam-app
LOG_GROUP=$(aws cloudformation describe-stack-resource --stack-name "$STACK" \
  --logical-resource-id TranscriptionLogs --query StackResourceDetail.PhysicalResourceId \
  --output text --region "$REGION")
aws logs tail "$LOG_GROUP" --since 30m --region "$REGION"

SM=$(aws cloudformation describe-stack-resource --stack-name "$STACK" \
  --logical-resource-id TranscriptionWorkflow --query StackResourceDetail.PhysicalResourceId \
  --output text --region "$REGION")
aws stepfunctions list-executions --state-machine-arn "$SM" --region "$REGION" \
  --query 'executions[0:10]' --output table

EXEC=$(aws stepfunctions list-executions --state-machine-arn "$SM" --region "$REGION" \
  --query "executions[?name=='$JOB_ID'].executionArn | [0]" --output text)
aws stepfunctions describe-execution --execution-arn "$EXEC" --region "$REGION"
aws stepfunctions get-execution-history --execution-arn "$EXEC" --region "$REGION" \
  --output json > /tmp/opencode/execution-history.json
```

Execution names equal `job_id`, so one `describe-execution` call maps an upload to every state. Inline Map failures appear as `Transcribe` iteration events in execution history. `RecordFailure` invokes `Finalize` with the caught error name.

### Known limits and skipped checks

- Deploy completed and health checked; no live quota-consuming transcription job was run with this build.
- 600 s/1200 s are default product limits. Full-duration live timing remains unverified; historical multi-chunk timing was 369.704 s.
- Recording provenance is unverifiable; `AllowRecordingTests=true` lets any guest declare a 20-minute recording.
- 3900 s lease vs 3600 s workflow timeout leaves recovery to the EventBridge failure rule.
- Old jobs claimed directly by the previous worker and lacking `execution_arn` are not resumed automatically; drain or replay them before rollout.
- SAM build needs `.venv/bin` on `PATH` so PythonPipBuilder finds pip.

## Repository Structure

```text
andaaz-se/
├── frontend/                  # Developer 1
├── backend/                   # Developer 2
│   ├── api/
│   │   ├── workflow.py
│   │   └── ...
│   ├── live.py                # Operator probe, safe output only
│   ├── recipe/handler.py      # Disabled mock handoff target
│   ├── tests/
│   │   ├── test_live.py
│   │   ├── test_recipe.py
│   │   └── test_workflow.py
│   └── transcription/
│       ├── handler.py
│       ├── media.py
│       ├── Dockerfile
│       └── requirements.txt
├── ai/                        # Developer 3
│   ├── handler.py
│   ├── agent.py
│   ├── tools.py
│   ├── video_analysis.py
│   ├── schemas.py
│   └── requirements.txt
├── infrastructure/            # Developer 2
│   ├── template.yaml
│   └── transcription.asl.json
└── README.md                  # Shared
```

### Local verification

```bash
uv run python -m pytest -q
uv run ruff check backend
sam validate -t infrastructure/template.yaml --lint --region ap-south-1
git diff --check
uv run python -m backend.live /path/to/sample.mp4
PATH="$PWD/.venv/bin:$PATH" DOCKER_HOST=unix:///run/user/1000/podman/podman.sock \
  sam build -t infrastructure/template.yaml
```

`uv run python -m backend.live FILE` only decodes and prints local metadata. Add `--live` only with approval; that call consumes one guest quota and must be run separately for each sample.

The real-model test is separate and never runs in unit tests by default.

```bash
uv pip install -r backend/transcription/requirements.txt
HINDI_MP4=/path/to/real-hindi-sample.mp4 MODEL_DIR=/opt/model \
  uv run --python 3.13 python -m pytest backend/tests/local_integration -q -s
```

Set `MODEL_DIR` to a directory containing Faster Whisper `small` weights. The container image packages those weights at `/opt/model`.

## Shared Milestones

- [ ] Assign developer names and finalize API and recipe schema contracts.
- [ ] Developer 1 completes mock frontend workflow.
- [x] Developer 2 completes upload and Faster Whisper transcription workflow with a mock recipe generator.
- [ ] Developer 3 completes standalone AI testing using sample videos and transcripts.
- [ ] Integrate the AI Lambda with EventBridge and S3 (Phase 6).
- [ ] Connect frontend to deployed API.
- [ ] Test end-to-end with a real cooking video.
- [ ] Test failed uploads, Faster Whisper transcription failures, uncertain measurements, and duplicate events.
- [ ] Verify private storage, access controls, and AWS cost limits.
- [ ] Record demo video and document deployment instructions.

## MVP Scope

Use one Strands Agent, small single-purpose Lambda functions, one Step Functions Standard workflow, one private S3 bucket, and asynchronous event-driven processing. Transcription workers run as container-image Lambdas with packaged Faster Whisper model weights (no external transcription API). Avoid additional databases, custom computer vision training, multi-agent orchestration, and user accounts for the controlled demo. Restrict access to the demo and obtain permission from recorded participants; public production deployment requires additional authentication, privacy, and abuse protections.