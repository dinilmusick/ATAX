#!/usr/bin/env python3
"""
Hydra GitHub -> GitLab Mirror Runner (Provider-Neutral Compute Job).

Designed to run on ANY eligible Gravity compute surface under profile `hydra.sync.v1`:
  - ATAX Remote workers
  - Non-repository CI (CircleCI, Semaphore, Buildkite, AppVeyor)
  - Cloud sandboxes (Daytona, E2B, Modal)

Mirrors all non-disposable owner repositories (INCLUDING `dinilmusick/ATAX`)
from GitHub to GitLab. Disposable FMRL-* bridge repos, tpl* template repos,
and explicitly excluded accounts (DEXTRO1N1LAEVO) are skipped.
"""

import argparse
import json
import os
import re
import subprocess
import sys
import tempfile
import urllib.error
import urllib.parse
import urllib.request

DISPOSABLE_BRIDGE_RE = re.compile(r"^FMRL(?:-|$)", re.IGNORECASE)
TEMPLATE_REPO_RE = re.compile(r"^tpl", re.IGNORECASE)


def http_json(url, headers, method="GET", payload=None, timeout=30):
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def redact(text, secrets):
    out = str(text or "")
    for secret in secrets:
        if secret:
            out = out.replace(secret, "***")
    return out


def mirror_repository(full_name, name, gh_token, gl_token, gl_owner, gl_headers):
    gl_path = f"{gl_owner}/{name}"
    encoded_path = urllib.parse.quote(gl_path, safe="")
    try:
        proj = http_json(f"https://gitlab.com/api/v4/projects/{encoded_path}", gl_headers)
    except urllib.error.HTTPError as exc:
        if exc.code != 404:
            raise
        proj = http_json(
            "https://gitlab.com/api/v4/projects",
            gl_headers,
            method="POST",
            payload={
                "name": name,
                "path": name,
                "visibility": "private",
                "initialize_with_readme": False,
            },
        )

    gl_http_path = proj["path_with_namespace"]
    with tempfile.TemporaryDirectory() as tmp:
        bare = os.path.join(tmp, f"{name}.git")
        src = f"https://x-access-token:{gh_token}@github.com/{full_name}.git"
        dst = f"https://oauth2:{gl_token}@gitlab.com/{gl_http_path}.git"
        env = {**os.environ, "GIT_TERMINAL_PROMPT": "0"}
        subprocess.run(
            ["git", "clone", "--mirror", src, bare],
            check=True,
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
        )
        # Strip GitHub-internal PR refs (refs/pull/*) which GitLab rejects as hidden refs.
        pr_refs = subprocess.run(
            ["git", "-C", bare, "for-each-ref", "--format=delete %(refname)", "refs/pull"],
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        if pr_refs.returncode == 0 and pr_refs.stdout.strip():
            subprocess.run(
                ["git", "-C", bare, "update-ref", "--stdin"],
                input=pr_refs.stdout,
                env=env,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
                text=True,
            )

        # Best-effort Git LFS sync when git-lfs is available so repos with LFS
        # pointers push their LFS objects before GitLab's pre-receive check runs.
        lfs_check = subprocess.run(
            ["git", "lfs", "version"],
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        if lfs_check.returncode == 0:
            subprocess.run(
                ["git", "-C", bare, "lfs", "fetch", "--all"],
                env=env,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
                text=True,
            )
            subprocess.run(
                ["git", "-C", bare, "lfs", "push", "--all", dst],
                env=env,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
                text=True,
            )

        # Push branches and tags; fall back to non-prune push if GitLab protected
        # branches reject --prune force deletion of default branch refs, or
        # disable LFS pre-receive enforcement on the private mirror if historical
        # LFS objects are missing on the source or git-lfs is unavailable.
        push = subprocess.run(
            ["git", "-C", bare, "push", "--mirror", "--prune", dst],
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
            text=True,
        )
        if push.returncode != 0 and "lfs objects are missing" in (push.stderr or "").lower():
            proj_id = proj.get("id")
            if proj_id is not None:
                try:
                    http_json(
                        f"https://gitlab.com/api/v4/projects/{proj_id}",
                        gl_headers,
                        method="PUT",
                        payload={"lfs_enabled": False},
                    )
                except Exception:
                    pass
            push = subprocess.run(
                ["git", "-C", bare, "push", "--mirror", "--prune", dst],
                env=env,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
                text=True,
            )
        if push.returncode != 0:
            fallback = subprocess.run(
                ["git", "-C", bare, "push", "--all", dst],
                env=env,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
                text=True,
            )
            tags = subprocess.run(
                ["git", "-C", bare, "push", "--tags", dst],
                env=env,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
                text=True,
            )
            if fallback.returncode != 0 or tags.returncode != 0:
                # Mirror repo may have diverged history or protected branch blocking force-push.
                proj_id = proj.get("id")
                if proj_id is not None:
                    try:
                        protected = http_json(
                            f"https://gitlab.com/api/v4/projects/{proj_id}/protected_branches",
                            gl_headers,
                        )
                        for branch_rule in protected or []:
                            bname = branch_rule.get("name")
                            if bname and not branch_rule.get("allow_force_push"):
                                enc_branch = urllib.parse.quote(bname, safe="")
                                try:
                                    http_json(
                                        f"https://gitlab.com/api/v4/projects/{proj_id}/protected_branches/{enc_branch}",
                                        gl_headers,
                                        method="PATCH",
                                        payload={"allow_force_push": True},
                                    )
                                except Exception:
                                    pass
                    except Exception:
                        pass
                force_all = subprocess.run(
                    ["git", "-C", bare, "push", "--force", "--all", dst],
                    env=env,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.PIPE,
                    text=True,
                )
                force_tags = subprocess.run(
                    ["git", "-C", bare, "push", "--force", "--tags", dst],
                    env=env,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.PIPE,
                    text=True,
                )
                if force_all.returncode != 0 or force_tags.returncode != 0:
                    detail = (
                        force_all.stderr
                        or force_tags.stderr
                        or fallback.stderr
                        or push.stderr
                        or tags.stderr
                        or ""
                    ).strip()
                    raise RuntimeError(f"git push failed: {detail[:600]}")

    return gl_http_path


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
    parser = argparse.ArgumentParser(description="Hydra GitHub -> GitLab Mirror Runner")
    parser.add_argument("--drive-id", default=os.environ.get("HYDRA_DRIVE_ID", ""))
    parser.add_argument("--repository", default=os.environ.get("HYDRA_TARGET_REPOSITORY", ""))
    parser.add_argument("--max-repos", type=int, default=int(os.environ.get("HYDRA_MAX_REPOS", "50") or "50"))
    parser.add_argument("--gitlab-namespace", default=os.environ.get("HYDRA_GITLAB_NAMESPACE", ""))
    parser.add_argument("--vault-broker-url", default=os.environ.get("ATAX_VAULT_BROKER_URL", ""))
    parser.add_argument("--vault-lease-token", default=os.environ.get("ATAX_VAULT_LEASE_TOKEN", ""))
    args = parser.parse_args()

    creds = redeem_atax_vault_lease(args.vault_broker_url.strip(), args.vault_lease_token.strip())
    gh_token = str(creds.get("HYDRA_GITHUB_TOKEN") or "").strip()
    gl_token = str(creds.get("HYDRA_GITLAB_TOKEN") or "").strip()
    if not gh_token or not gl_token:
        print(json.dumps({"ok": False, "error": "ATAX Vault lease missing required HYDRA_GITHUB_TOKEN / HYDRA_GITLAB_TOKEN"}))
        sys.exit(1)

    secrets = [gh_token, gl_token]
    gh_headers = {
        "Authorization": f"Bearer {gh_token}",
        "Accept": "application/vnd.github+json",
        "User-Agent": "ATAX-Hydra-Mirror/2.0",
    }
    gl_headers = {
        "PRIVATE-TOKEN": gl_token,
        "Accept": "application/json",
        "Content-Type": "application/json",
        "User-Agent": "ATAX-Hydra-Mirror/2.0",
    }

    gl_user = http_json("https://gitlab.com/api/v4/user", gl_headers)
    gl_owner = (args.gitlab_namespace or "").strip().strip("/") or gl_user["username"]
    max_repos = max(1, min(200, args.max_repos))

    target_repo = (args.repository or "").strip()
    if target_repo:
        repos = [http_json(f"https://api.github.com/repos/{target_repo}", gh_headers)]
    else:
        repos = []
        page = 1
        while len(repos) < max_repos:
            batch = http_json(
                f"https://api.github.com/user/repos?per_page=100&page={page}&sort=updated&affiliation=owner",
                gh_headers,
            )
            if not batch:
                break
            repos.extend(batch)
            if len(batch) < 100:
                break
            page += 1

    synced, skipped, failed = [], [], []
    for repo in repos[:max_repos]:
        full_name = repo.get("full_name", "")
        name = repo.get("name", "")
        owner = (repo.get("owner") or {}).get("login", "")
        if not full_name or not name:
            continue
        if DISPOSABLE_BRIDGE_RE.match(name) or TEMPLATE_REPO_RE.match(name) or owner.upper() == "DEXTRO1N1LAEVO":
            reason = "excluded_template_repo" if TEMPLATE_REPO_RE.match(name) else "disposable_or_excluded"
            skipped.append({"repository": full_name, "reason": reason})
            continue
        if repo.get("size", 0) == 0:
            skipped.append({"repository": full_name, "reason": "empty"})
            continue

        try:
            gl_http_path = mirror_repository(full_name, name, gh_token, gl_token, gl_owner, gl_headers)
            synced.append({"repository": full_name, "gitlab_path": gl_http_path})
        except Exception as exc:
            failed.append({"repository": full_name, "error": redact(str(exc), secrets)[:240]})

    result = {
        "ok": len(failed) == 0,
        "drive_id": args.drive_id or None,
        "synced_count": len(synced),
        "skipped_count": len(skipped),
        "failed_count": len(failed),
        "synced": synced,
        "skipped": skipped,
        "failed": failed,
    }
    print(json.dumps(result, indent=2))
    if failed:
        sys.exit(1)


if __name__ == "__main__":
    main()
