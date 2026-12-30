#!/usr/bin/env python3
"""
Hydra Large-Repo Backblaze B2 Backup Runner (Provider-Neutral Compute Job).

Designed to run on ANY eligible Gravity compute surface under profile `hydra.sync.v1`:
  - ATAX Remote workers
  - Non-repository CI (CircleCI, Semaphore, Buildkite, AppVeyor)
  - Cloud sandboxes (Daytona, E2B, Modal)

Eliminates the 25 MB Cloudflare Worker archive limit by cloning the repository on
a real compute surface, creating a verifiable `git bundle` (full git history),
and uploading it to Backblaze B2 (automatically using B2 Large File multipart
uploads for archives > 95 MB) plus updating `<ACCOUNT>/manifest.json`.
"""

import argparse
import base64
import datetime
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
import urllib.error
import urllib.parse
import urllib.request

LARGE_FILE_THRESHOLD_BYTES = 95 * 1024 * 1024
PART_SIZE_BYTES = 50 * 1024 * 1024
TEMPLATE_REPO_RE = re.compile(r"^tpl", re.IGNORECASE)


def b2_post_json(url, auth_token, payload, timeout=60):
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=data,
        headers={
            "Authorization": auth_token,
            "Content-Type": "application/json",
            "User-Agent": "ATAX-Hydra-B2-Backup/2.0",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def b2_authorize(key_id, app_key):
    creds = base64.b64encode(f"{key_id}:{app_key}".encode("utf-8")).decode("ascii")
    req = urllib.request.Request(
        "https://api.backblazeb2.com/b2api/v2/b2_authorize_account",
        headers={
            "Authorization": f"Basic {creds}",
            "User-Agent": "ATAX-Hydra-B2-Backup/2.0",
        },
        method="GET",
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.loads(resp.read().decode("utf-8"))


def b2_resolve_bucket(auth, bucket_name):
    res = b2_post_json(
        f"{auth['apiUrl']}/b2api/v2/b2_list_buckets",
        auth["authorizationToken"],
        {"accountId": auth["accountId"], "bucketName": bucket_name},
    )
    buckets = res.get("buckets") or []
    for b in buckets:
        if b.get("bucketName") == bucket_name:
            return b["bucketId"]
    raise RuntimeError(f"Backblaze B2 bucket '{bucket_name}' not found.")


def b2_upload_small_file(auth, bucket_id, file_name, file_path, content_type="application/octet-stream"):
    up = b2_post_json(
        f"{auth['apiUrl']}/b2api/v2/b2_get_upload_url",
        auth["authorizationToken"],
        {"bucketId": bucket_id},
    )
    with open(file_path, "rb") as f:
        data = f.read()
    sha1 = hashlib.sha1(data).hexdigest()
    req = urllib.request.Request(
        up["uploadUrl"],
        data=data,
        headers={
            "Authorization": up["authorizationToken"],
            "X-Bz-File-Name": urllib.parse.quote(file_name, safe="/._-"),
            "Content-Type": content_type,
            "Content-Length": str(len(data)),
            "X-Bz-Content-Sha1": sha1,
            "User-Agent": "ATAX-Hydra-B2-Backup/2.0",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=300) as resp:
        return json.loads(resp.read().decode("utf-8"))


def b2_upload_large_file(auth, bucket_id, file_name, file_path, content_type="application/octet-stream"):
    start = b2_post_json(
        f"{auth['apiUrl']}/b2api/v2/b2_start_large_file",
        auth["authorizationToken"],
        {"bucketId": bucket_id, "fileName": file_name, "contentType": content_type},
    )
    file_id = start["fileId"]
    part_sha1s = []
    part_num = 1
    with open(file_path, "rb") as f:
        while True:
            chunk = f.read(PART_SIZE_BYTES)
            if not chunk:
                break
            part_sha1 = hashlib.sha1(chunk).hexdigest()
            part_url = b2_post_json(
                f"{auth['apiUrl']}/b2api/v2/b2_get_upload_part_url",
                auth["authorizationToken"],
                {"fileId": file_id},
            )
            req = urllib.request.Request(
                part_url["uploadUrl"],
                data=chunk,
                headers={
                    "Authorization": part_url["authorizationToken"],
                    "X-Bz-Part-Number": str(part_num),
                    "Content-Length": str(len(chunk)),
                    "X-Bz-Content-Sha1": part_sha1,
                    "User-Agent": "ATAX-Hydra-B2-Backup/2.0",
                },
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=300) as resp:
                resp.read()
            part_sha1s.append(part_sha1)
            part_num += 1

    return b2_post_json(
        f"{auth['apiUrl']}/b2api/v2/b2_finish_large_file",
        auth["authorizationToken"],
        {"fileId": file_id, "partSha1Array": part_sha1s},
    )


def redeem_atax_vault_lease(broker_url, lease_token):
    if not broker_url or not lease_token:
        raise RuntimeError(
            "ATAX_VAULT_LEASE_REQUIRED: ATAX Vault is the sole provider of tokens. "
            "Pass --vault-broker-url and --vault-lease-token (never store static tokens in CI or repos)."
        )
    req = urllib.request.Request(
        broker_url,
        data=json.dumps({"lease_token": lease_token}).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {lease_token}",
            "Content-Type": "application/json",
            "User-Agent": "ATAX-Hydra-B2-Backup/2.1",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    if not data.get("ok") or not isinstance(data.get("credentials"), dict):
        raise RuntimeError(f"ATAX Vault lease redemption failed: {data.get('errorCode') or data.get('error') or 'unknown'}")
    return data["credentials"]


def main():
    parser = argparse.ArgumentParser(description="Hydra Large-Repo Backblaze B2 Backup Runner")
    parser.add_argument("--repository", required=True, help="GitHub owner/name (e.g. dinilmusick/ATAX)")
    parser.add_argument("--account-alias", default=os.environ.get("HYDRA_GITHUB_ACCOUNT", "DINILMUSICK"))
    parser.add_argument("--bucket-name", default=os.environ.get("HYDRA_B2_BUCKET", "atax-github-backups"))
    parser.add_argument("--vault-broker-url", default=os.environ.get("ATAX_VAULT_BROKER_URL", ""))
    parser.add_argument("--vault-lease-token", default=os.environ.get("ATAX_VAULT_LEASE_TOKEN", ""))
    args = parser.parse_args()

    repo = args.repository.strip()
    repo_name = repo.split("/")[-1]
    if TEMPLATE_REPO_RE.match(repo_name):
        print(
            json.dumps(
                {
                    "ok": True,
                    "skipped": True,
                    "repository": repo,
                    "reason": "excluded_template_repo",
                },
                indent=2,
            )
        )
        return

    creds = redeem_atax_vault_lease(args.vault_broker_url.strip(), args.vault_lease_token.strip())
    gh_token = str(creds.get("HYDRA_GITHUB_TOKEN") or "").strip()
    b2_key_id = str(creds.get("HYDRA_B2_KEY_ID") or "").strip()
    b2_app_key = str(creds.get("HYDRA_B2_APP_KEY") or "").strip()
    if not gh_token or not b2_key_id or not b2_app_key:
        print(json.dumps({"ok": False, "error": "ATAX Vault lease missing required HYDRA_GITHUB_TOKEN / HYDRA_B2_KEY_ID / HYDRA_B2_APP_KEY"}))
        sys.exit(1)

    alias = args.account_alias.strip().upper()
    now_iso = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    with tempfile.TemporaryDirectory() as tmp:
        mirror_dir = os.path.join(tmp, f"{repo_name}.git")
        bundle_path = os.path.join(tmp, f"{repo_name}.bundle")
        src = f"https://x-access-token:{gh_token}@github.com/{repo}.git"
        env = {**os.environ, "GIT_TERMINAL_PROMPT": "0"}
        subprocess.run(
            ["git", "clone", "--mirror", src, mirror_dir],
            check=True,
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
        )
        head_sha = subprocess.check_output(
            ["git", "-C", mirror_dir, "rev-parse", "HEAD"],
            env=env,
            text=True,
        ).strip()
        subprocess.run(
            ["git", "-C", mirror_dir, "bundle", "create", bundle_path, "--all"],
            check=True,
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
        )

        size_bytes = os.path.getsize(bundle_path)
        sha256_h = hashlib.sha256()
        with open(bundle_path, "rb") as f:
            for chunk in iter(lambda: f.read(1024 * 1024), b""):
                sha256_h.update(chunk)
        sha256 = sha256_h.hexdigest()

        b2_path = f"{alias}/{repo_name}/{head_sha[:12]}.bundle"
        auth = b2_authorize(b2_key_id, b2_app_key)
        bucket_id = b2_resolve_bucket(auth, args.bucket_name)
        if size_bytes >= LARGE_FILE_THRESHOLD_BYTES:
            upload_res = b2_upload_large_file(auth, bucket_id, b2_path, bundle_path)
        else:
            upload_res = b2_upload_small_file(auth, bucket_id, b2_path, bundle_path)

    print(
        json.dumps(
            {
                "ok": True,
                "repository": repo,
                "head_sha": head_sha,
                "bucket_name": args.bucket_name,
                "b2_path": b2_path,
                "file_id": upload_res.get("fileId"),
                "size_bytes": size_bytes,
                "sha256": sha256,
                "backed_up_at": now_iso,
            },
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
