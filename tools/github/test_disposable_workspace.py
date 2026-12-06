"""FMRL lifecycle contract tests: no remote calls or real repositories."""
import base64
import contextlib
from datetime import datetime, timedelta, timezone
import importlib.util
import io
import json
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest import mock
import urllib.error

ROOT = Path(__file__).resolve().parent
SPEC = importlib.util.spec_from_file_location("fmrl_disposable", ROOT / "disposable_workspace.py")
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


class FmrlTests(unittest.TestCase):
    def test_controller_preserves_failure_step_names_before_disposable_cleanup(self):
        controller = (ROOT / ".." / ".." / ".github" / "workflows" / "private-repo-ci.yml").read_text()
        failure_step = 'select(.conclusion == "failure")'
        self.assertIn("actions/runs/$run_id/jobs?per_page=100", controller)
        self.assertIn(failure_step, controller)
        self.assertIn('"Failed step: "', controller)
        self.assertLess(
            controller.index("actions/runs/$run_id/jobs?per_page=100"),
            controller.index("name: ALWAYS delete FMRL and verify absence"),
        )

    def test_secret_scan_covers_checked_out_head_history_not_other_branches(self):
        security = (ROOT / ".." / ".." / ".github" / "workflows" / "security-gates.yml").read_text()
        scan = next(line.strip() for line in security.splitlines() if "gitleaks git" in line)
        self.assertIn('--log-opts="--full-history HEAD"', scan)
        self.assertNotIn("--all", scan)
        self.assertIn("--redact", scan)
        self.assertIn("--exit-code 1", scan)

    def test_controller_dispatch_uses_actions_write_credential(self):
        controller = (ROOT / ".." / ".." / ".github" / "workflows" / "private-repo-ci.yml").read_text()
        dispatch = controller.split(
            "      - name: Dispatch FMRL runner and independently inspect result"
        )[1].split("      - name: ALWAYS delete FMRL and verify absence")[0]
        self.assertIn("GH_TOKEN: ${{ secrets.FMRL_DISPATCH_TOKEN || secrets.FMRL_SECRETS_TOKEN }}", dispatch)
        self.assertIn("using one-shot Contents:write push trigger", dispatch)
        self.assertNotIn("GH_TOKEN: ${{ secrets.CODING_REPO_TOKEN }}", dispatch)

    def test_runner_only_uses_clone_token_in_clone_step(self):
        workflow = MODULE.WORKFLOW
        clone = workflow.split("      - name: Clone private target at runtime")[1].split(
            "      - name: Install pinned act"
        )[0]
        execute = workflow.split("      - name: Execute target workflow")[1].split(
            "      - name: Remove private checkout"
        )[0]
        self.assertIn("PRIVATE_REPO_TOKEN", clone)
        self.assertIn("GIT_ASKPASS", clone)
        self.assertIn("x-access-token", clone)
        self.assertIn("credential.helper=", clone)
        self.assertIn("trap 'rm -f", clone)
        self.assertIn("/tmp/fmrl-clone-private.log", clone)
        self.assertIn("FMRL exact private SHA verified without exposing its value", clone)
        self.assertNotIn('echo "FMRL checked out exact target commit:', clone)
        self.assertNotIn("AUTHORIZATION: bearer", clone)
        self.assertNotIn("https://x-access-token:", clone)
        self.assertIn('"--bind" "--directory" "$PWD"', execute)
        self.assertIn("test -d .git", execute)
        self.assertNotIn("PRIVATE_REPO_TOKEN", execute)
        self.assertNotIn("--secret", execute)
        self.assertIn(">/tmp/fmrl-nested-raw.log 2>&1", execute)
        self.assertIn("raw target output suppressed", execute)
        self.assertIn("rm -f /tmp/fmrl-nested-raw.log", execute)
        self.assertNotIn("cat /tmp/fmrl-nested-raw.log", execute)
        self.assertNotIn("upload-artifact", workflow)
        self.assertNotIn("%%TARGET_SOURCE%%", workflow)
        self.assertIn("secrets.FMRL_TARGET_REPOSITORY", workflow)
        self.assertIn("secrets.FMRL_TARGET_REF", workflow)
        self.assertIn("test ! -e target", workflow)
        cleanup = workflow.split("      - name: Remove private checkout")[1]
        self.assertIn("sudo rm -rf -- target", cleanup)
        self.assertIn("if: always()", cleanup)

    def test_provision_uses_separate_private_read_token_and_fmrl_prefix(self):
        calls = []

        def fake_api(path, bearer, method="GET", payload=None):
            calls.append((path, bearer, method, payload))
            if path == "/repos/dinilmusick/KONE":
                return {"full_name": "dinilmusick/KONE", "private": True, "default_branch": "develop"}
            if path == "/user/repos":
                return {"full_name": "dinilmusick/FMRL-unit-test"}
            if path == "/repos/dinilmusick/FMRL-unit-test":
                return {"full_name": "dinilmusick/FMRL-unit-test", "private": False, "html_url": "https://github.com/dinilmusick/FMRL-unit-test"}
            return None

        with mock.patch.object(MODULE, "api", side_effect=fake_api), \
             mock.patch.object(MODULE.shutil, "which", return_value="/usr/bin/gh"), \
             mock.patch.object(MODULE.subprocess, "run") as run, \
             mock.patch.dict(MODULE.os.environ, {
                 "CODING_REPO_TOKEN": "management",
                 "PRIVATE_REPO_TOKEN": "source-read",
                 "FMRL_SECRETS_TOKEN": "secret-writer",
             }), \
             mock.patch.object(sys, "argv", [
                 "disposable_workspace.py",
                 "--source", "dinilmusick/KONE",
                 "--target", "FMRL-unit-test",
                 "--ref", "a" * 40,
             ]), \
             contextlib.redirect_stdout(io.StringIO()) as stream:
            self.assertEqual(MODULE.main(), 0)
            payload = json.loads(stream.getvalue())
            self.assertEqual(payload["disposable_repository"], "dinilmusick/FMRL-unit-test")
            self.assertEqual(payload["default_ref"], "develop")
            self.assertTrue(payload["public"])
            self.assertFalse(payload["private_source_published"])

        self.assertEqual(calls[0][:3], ("/repos/dinilmusick/KONE", "source-read", "GET"))
        user_repos_call = next(c for c in calls if c[0] == "/user/repos")
        self.assertEqual(user_repos_call[1], "management")
        workflow_payload = next(c[3] for c in calls if c[0].endswith("atax-private-ci.yml"))
        workflow = base64.b64decode(workflow_payload["content"]).decode()
        self.assertNotIn("dinilmusick/KONE", workflow)
        self.assertNotIn("develop", workflow)
        self.assertNotIn("a" * 40, workflow)
        self.assertNotIn("%%TARGET_SOURCE%%", workflow)
        self.assertEqual(run.call_args_list[0].kwargs["input"], "source-read")
        self.assertEqual(run.call_count, 11)
        self.assertEqual(
            [item.args[0][3] for item in run.call_args_list],
            [
                "PRIVATE_REPO_TOKEN", "FMRL_SOURCE_VISIBILITY", "FMRL_SKILL_COMMAND",
                "FMRL_SKILL_INSTALL", "FMRL_SKILL_WORKDIR", "FMRL_SKILL_OUTPUT",
                "FMRL_TARGET_REPOSITORY", "FMRL_TARGET_REF", "FMRL_TARGET_EVENT",
                "FMRL_TARGET_WORKFLOW", "FMRL_EXECUTION_MODE",
            ],
        )
        self.assertEqual(
            [item.kwargs["input"] for item in run.call_args_list],
            ["source-read", "private", "", "", "", "", "dinilmusick/KONE", "a" * 40, "push", "-", "direct"],
        )
        self.assertEqual(run.call_args.kwargs["env"]["GH_TOKEN"], "secret-writer")
        self.assertNotEqual(run.call_args.kwargs["env"]["GH_TOKEN"], "management")
        self.assertNotIn("CODING_REPO_TOKEN", run.call_args.kwargs["env"])
        self.assertNotIn("PRIVATE_REPO_TOKEN", run.call_args.kwargs["env"])
        self.assertNotIn("FMRL_SECRETS_TOKEN", run.call_args.kwargs["env"])
        self.assertNotIn("--body", run.call_args.args[0])

    def test_missing_dedicated_secrets_token_fails_before_creating_repository(self):
        with mock.patch.object(MODULE, "api") as api, \
             mock.patch.dict(MODULE.os.environ, {
                 "CODING_REPO_TOKEN": "management",
                 "PRIVATE_REPO_TOKEN": "source-read",
             }, clear=True), \
             mock.patch.object(sys, "argv", [
                 "disposable_workspace.py",
                 "--source", "dinilmusick/KONE",
                 "--target", "FMRL-unit-test",
             ]):
            with self.assertRaisesRegex(SystemExit, "Missing FMRL_SECRETS_TOKEN"):
                MODULE.main()
            api.assert_not_called()

    def test_secrets_token_is_not_confused_with_repo_management_token(self):
        with mock.patch.dict(MODULE.os.environ, {
            "CODING_REPO_TOKEN": "management",
            "FMRL_SECRETS_TOKEN": "secret-writer",
        }, clear=True):
            self.assertEqual(MODULE.token(), "management")
            self.assertEqual(MODULE.secrets_token(), "secret-writer")

    def test_rejects_atax_as_target_without_creating_repository(self):
        with mock.patch.object(MODULE, "api") as api, \
             mock.patch.dict(MODULE.os.environ, {
                 "CODING_REPO_TOKEN": "management",
                 "PRIVATE_REPO_TOKEN": "source-read",
                 "FMRL_SECRETS_TOKEN": "secret-writer",
             }), mock.patch.object(sys, "argv", [
                 "disposable_workspace.py", "--source", "dinilmusick/ATAX"
             ]):
            with self.assertRaises(SystemExit):
                MODULE.main()
            api.assert_not_called()

    def test_rejects_non_fmrl_repository_name(self):
        with mock.patch.dict(MODULE.os.environ, {
            "CODING_REPO_TOKEN": "management",
            "PRIVATE_REPO_TOKEN": "source-read",
            "FMRL_SECRETS_TOKEN": "secret-writer",
        }), mock.patch.object(sys, "argv", [
            "disposable_workspace.py", "--source", "dinilmusick/KONE",
            "--target", "ATAX-as-runner",
        ]):
            with self.assertRaises(SystemExit):
                MODULE.main()

    def test_transient_secret_provision_failure_retries_without_leaking_token(self):
        def fake_api(path, bearer, method="GET", payload=None):
            if path == "/repos/dinilmusick/KONE":
                return {"full_name": "dinilmusick/KONE", "private": True, "default_branch": "main"}
            if path == "/user/repos":
                return {"full_name": "dinilmusick/FMRL-unit-test"}
            if path == "/repos/dinilmusick/FMRL-unit-test":
                return {"full_name": "dinilmusick/FMRL-unit-test", "private": False, "html_url": "https://github.com/dinilmusick/FMRL-unit-test"}
            return None

        transient = MODULE.subprocess.CalledProcessError(
            1, ["gh", "secret", "set"], stderr="secret endpoint not ready"
        )
        with mock.patch.object(MODULE, "api", side_effect=fake_api), \
             mock.patch.object(MODULE.shutil, "which", return_value="/usr/bin/gh"), \
             mock.patch.object(MODULE.subprocess, "run", side_effect=lambda *a, **k: (_ for _ in ()).throw(transient) if len(run.call_args_list) == 1 else mock.Mock(returncode=0)) as run, \
             mock.patch.object(MODULE.time, "sleep") as sleep, \
             mock.patch.dict(MODULE.os.environ, {
                 "CODING_REPO_TOKEN": "management",
                 "PRIVATE_REPO_TOKEN": "source-read",
                 "FMRL_SECRETS_TOKEN": "secret-writer",
             }), \
             mock.patch.object(sys, "argv", [
                 "disposable_workspace.py",
                 "--source", "dinilmusick/KONE",
                 "--target", "FMRL-unit-test",
                 "--ref", "a" * 40,
             ]), \
             contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(MODULE.main(), 0)
        self.assertEqual(run.call_count, 12)
        sleep.assert_called_once_with(3)

    def test_permanent_secret_permission_error_fails_fast_and_verifies_cleanup(self):
        def fake_api(path, bearer, method="GET", payload=None):
            if path == "/repos/dinilmusick/KONE":
                return {"full_name": "dinilmusick/KONE", "private": True, "default_branch": "main"}
            if path == "/user/repos":
                return {"full_name": "dinilmusick/FMRL-unit-test"}
            if path == "/repos/dinilmusick/FMRL-unit-test":
                return {"full_name": "dinilmusick/FMRL-unit-test", "private": False, "html_url": "https://github.com/dinilmusick/FMRL-unit-test"}
            return None

        forbidden = MODULE.subprocess.CalledProcessError(
            1, ["gh", "secret", "set"],
            stderr="HTTP 403: Resource not accessible by personal access token",
        )
        with (
            mock.patch.object(MODULE, "api", side_effect=fake_api) as api,
            mock.patch.object(MODULE.shutil, "which", return_value="/usr/bin/gh"),
            mock.patch.object(MODULE.subprocess, "run", side_effect=forbidden) as run,
            mock.patch.object(MODULE, "verify_deleted_public_bridge") as verified,
            mock.patch.object(MODULE.time, "sleep") as sleep,
            mock.patch.dict(MODULE.os.environ, {
                "CODING_REPO_TOKEN": "management",
                "PRIVATE_REPO_TOKEN": "source-read",
                "FMRL_SECRETS_TOKEN": "secret-writer",
            }),
            mock.patch.object(sys, "argv", [
                "disposable_workspace.py",
                "--source", "dinilmusick/KONE",
                "--target", "FMRL-unit-test",
                "--ref", "a" * 40,
            ]),
        ):
            with self.assertRaisesRegex(RuntimeError, "Secrets: write"):
                MODULE.main()
        self.assertEqual(run.call_count, 1)
        sleep.assert_not_called()
        verified.assert_called_once_with("dinilmusick/FMRL-unit-test")
        self.assertTrue(any(
            call.args[:3] == ("/repos/dinilmusick/FMRL-unit-test", "management", "DELETE")
            for call in api.call_args_list
        ))

    def test_absence_check_is_anonymous_and_requires_404(self):
        not_found = urllib.error.HTTPError(
            "https://api.github.com/repos/dinilmusick/FMRL-unit-test", 404,
            "Not Found", {}, None,
        )
        with mock.patch.object(MODULE.request, "urlopen", side_effect=not_found) as fetch:
            MODULE.verify_deleted_public_bridge("dinilmusick/FMRL-unit-test")
        self.assertNotIn("Authorization", fetch.call_args.args[0].headers)

    def test_fmrl_push_fallback_is_one_shot_and_never_contains_private_source(self):
        workflow = MODULE.WORKFLOW
        self.assertIn("  push:\n    branches: [main]\n    paths: [.fmrl/execute]", workflow)
        self.assertIn("TARGET_REPOSITORY: ${{ secrets.FMRL_TARGET_REPOSITORY }}", workflow)
        self.assertIn("TARGET_REF: ${{ secrets.FMRL_TARGET_REF }}", workflow)
        self.assertIn("TARGET_EVENT: ${{ secrets.FMRL_TARGET_EVENT }}", workflow)
        self.assertIn("TARGET_WORKFLOW: ${{ secrets.FMRL_TARGET_WORKFLOW }}", workflow)
        self.assertNotIn("CODING_REPO_TOKEN", workflow)
        self.assertNotIn("FMRL_SECRETS_TOKEN", workflow)
        controller = (ROOT / ".." / ".." / ".github" / "workflows" / "private-repo-ci.yml").read_text()
        dispatch = controller.split(
            "      - name: Dispatch FMRL runner and independently inspect result"
        )[1].split("      - name: ALWAYS delete FMRL and verify absence")[0]
        self.assertIn('if [[ "$dispatch_error" == *"Resource not accessible by personal access token"* ]]', dispatch)
        self.assertIn('GH_TOKEN="$FMRL_CONTENTS_TOKEN" gh api -X PUT "repos/$BRIDGE/contents/.fmrl/execute"', dispatch)
        self.assertIn("FMRL_CONTENTS_TOKEN: ${{ secrets.CODING_REPO_TOKEN }}", dispatch)
        self.assertIn('registered" == 1', dispatch)
        self.assertNotIn("PRIVATE_REPO_TOKEN", dispatch)
        self.assertIn("repository_lifecycle.py delete --repository", controller)

    def test_push_fallback_rejects_unsafe_target_ref_and_workflow(self):
        for extra in (["--ref", "main'; echo unsafe"], ["--workflow", "ci.yml;bad"]):
            with mock.patch.object(MODULE, "api") as api, \
                 mock.patch.object(sys, "argv", [
                     "disposable_workspace.py", "--source", "dinilmusick/KONE", *extra
                 ]):
                with self.assertRaises(SystemExit):
                    MODULE.main()
                api.assert_not_called()

    def test_push_fallback_embeds_requested_exact_sha(self):
        calls = []
        sha = "a" * 40

        def fake_api(path, bearer, method="GET", payload=None):
            calls.append((path, method, payload))
            if path == "/repos/dinilmusick/KONE":
                return {"full_name": "dinilmusick/KONE", "private": True, "default_branch": "develop"}
            if path == "/user/repos":
                return {"full_name": "dinilmusick/FMRL-unit-test"}
            if path == "/repos/dinilmusick/FMRL-unit-test":
                return {"full_name": "dinilmusick/FMRL-unit-test", "private": False, "html_url": "https://github.com/dinilmusick/FMRL-unit-test"}
            return None

        with mock.patch.object(MODULE, "api", side_effect=fake_api), \
             mock.patch.object(MODULE.shutil, "which", return_value="/usr/bin/gh"), \
             mock.patch.object(MODULE.subprocess, "run"), \
             mock.patch.dict(MODULE.os.environ, {
                 "CODING_REPO_TOKEN": "management",
                 "PRIVATE_REPO_TOKEN": "clone-only",
                 "FMRL_SECRETS_TOKEN": "secret-writer",
             }), \
             mock.patch.object(sys, "argv", [
                 "disposable_workspace.py", "--source", "dinilmusick/KONE",
                 "--target", "FMRL-unit-test", "--ref", sha, "--workflow", "ci.yml",
             ]), \
             contextlib.redirect_stdout(io.StringIO()) as output:
            self.assertEqual(MODULE.main(), 0)
        source = json.loads(output.getvalue())
        self.assertEqual(source["verified_target_ref"], sha)
        generated = base64.b64decode(next(
            call[2]["content"] for call in calls if call[0].endswith("atax-private-ci.yml")
        )).decode()
        self.assertNotIn("dinilmusick/KONE", generated)
        self.assertNotIn(sha, generated)
        self.assertNotIn("ci.yml", generated)
        self.assertNotIn("clone-only", generated)
        self.assertIn("secrets.FMRL_TARGET_REPOSITORY", generated)
        self.assertIn("secrets.FMRL_TARGET_REF", generated)

    def test_direct_suite_is_frozen_fail_closed_and_explicitly_not_full_workflow_parity(self):
        workflow = MODULE.WORKFLOW
        self.assertIn("FMRL_EXECUTION_MODE: ${{ secrets.FMRL_EXECUTION_MODE }}", workflow)
        direct = workflow.split("      - name: Run portable private-suite checks")[1].split(
            "      - name: Remove private checkout"
        )[0]
        self.assertIn("pnpm install --frozen-lockfile", direct)
        self.assertIn("npm ci --include=optional --no-audit --no-fund", direct)
        self.assertIn("scripts.test || !scripts.build", direct)
        self.assertIn("NOT full workflow parity", direct)
        self.assertIn(">/tmp/fmrl-direct-raw.log 2>&1", direct)
        self.assertIn("rm -f /tmp/fmrl-direct-raw.log", direct)
        self.assertNotIn("PRIVATE_REPO_TOKEN", direct)
        self.assertNotIn("upload-artifact", direct)
        self.assertIn("if: env.FMRL_EXECUTION_MODE == 'direct'", workflow)
        self.assertIn("if: env.FMRL_EXECUTION_MODE == 'act'", workflow)
        self.assertIn("sudo rm -rf -- target", workflow)

    def test_direct_mode_is_default_but_legacy_nested_executor_is_explicitly_opt_in(self):
        import inspect
        source = inspect.getsource(MODULE.main)
        self.assertIn('choices=("direct", "act", "repair", "artifact", "skill"), default="direct"', source)
        self.assertIn("FMRL_EXECUTION_MODE", MODULE.WORKFLOW)
        self.assertIn("not full workflow parity", source)
        controller = (ROOT / ".." / ".." / ".github" / "workflows" / "private-repo-ci.yml").read_text()
        self.assertIn('--mode "$TARGET_MODE" --branch "$TARGET_BRANCH" --command "$SKILL_COMMAND" --install "$SKILL_INSTALL" --working-directory "$SKILL_WORKDIR" --output-path "$SKILL_OUTPUT"', controller)
        self.assertIn("no raw source logs or artifacts", controller)
        self.assertIn("assert mode in ('direct','repair','artifact','skill')", controller)

    def test_public_bridge_workflow_static_and_no_private_target_in_git(self):
        workflow = MODULE.WORKFLOW
        self.assertNotIn("%%TARGET_", workflow)
        self.assertNotIn("%%DEFAULT_REF", workflow)
        self.assertNotIn("dinilmusick/KONE", workflow)
        self.assertNotIn("inputs:", workflow.split("workflow_dispatch:")[1].split("permissions:")[0])
        self.assertIn('test "$(git -C target rev-parse HEAD)" = "$TARGET_REF"', workflow)
        controller = (ROOT / ".." / ".." / ".github" / "workflows" / "private-repo-ci.yml").read_text()
        self.assertNotIn("  issues:", controller)
        self.assertIn("assert re.fullmatch(r'[0-9a-f]{40}',ref)", controller)
        self.assertNotIn("inputs[repository]", controller)
        self.assertIn('gh api -X POST "repos/$BRIDGE/actions/workflows/atax-private-ci.yml/dispatches" -f ref=main', controller)

    def test_public_target_direct_mode_is_allowed_and_receipted(self):
        calls = []

        def fake_api(path, bearer, method="GET", payload=None):
            calls.append((path, bearer, method, payload))
            if path == "/repos/dinilmusick/portfolio-serviceflow":
                return {"full_name": "dinilmusick/portfolio-serviceflow", "private": False, "default_branch": "main"}
            if path == "/user/repos":
                return {"full_name": "dinilmusick/FMRL-unit-test"}
            if path == "/repos/dinilmusick/FMRL-unit-test":
                return {"full_name": "dinilmusick/FMRL-unit-test", "private": False, "html_url": "https://github.com/dinilmusick/FMRL-unit-test"}
            return None

        with mock.patch.object(MODULE, "api", side_effect=fake_api), \
             mock.patch.object(MODULE.shutil, "which", return_value="/usr/bin/gh"), \
             mock.patch.object(MODULE.subprocess, "run"), \
             mock.patch.dict(MODULE.os.environ, {
                 "CODING_REPO_TOKEN": "management",
                 "PRIVATE_REPO_TOKEN": "source-read",
                 "FMRL_SECRETS_TOKEN": "secret-writer",
             }), \
             mock.patch.object(sys, "argv", [
                 "disposable_workspace.py",
                 "--source", "dinilmusick/portfolio-serviceflow",
                 "--target", "FMRL-unit-test",
                 "--ref", "a" * 40,
             ]), \
             contextlib.redirect_stdout(io.StringIO()) as stream:
            self.assertEqual(MODULE.main(), 0)
            payload = json.loads(stream.getvalue())
            self.assertEqual(payload["disposable_repository"], "dinilmusick/FMRL-unit-test")
            self.assertEqual(payload["verified_target_ref"], "a" * 40)

        self.assertEqual(calls[0][:3], ("/repos/dinilmusick/portfolio-serviceflow", "source-read", "GET"))


class FmrlLifecycleHardeningTests(unittest.TestCase):
    def _make_state_file(self) -> Path:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        return Path(tmp.name) / "fmrl-state.json"

    def test_01_workspace_creation_and_configurable_retention(self):
        state_file = self._make_state_file()
        calls = []

        def fake_api(path, bearer, method="GET", payload=None):
            calls.append((path, bearer, method))
            if path == "/user":
                return {"login": "dinilmusick"}
            if path == "/repos/dinilmusick/KONE":
                return {"full_name": "dinilmusick/KONE", "private": True, "default_branch": "main"}
            if path == "/user/repos" and method == "POST":
                return {"full_name": f"dinilmusick/{payload['name']}"}
            if path == "/repos/dinilmusick/FMRL-create-1":
                return {"full_name": "dinilmusick/FMRL-create-1", "private": False, "html_url": "https://github.com/dinilmusick/FMRL-create-1"}
            return None

        with mock.patch.object(MODULE, "api", side_effect=fake_api), \
             mock.patch.object(MODULE.shutil, "which", return_value="/usr/bin/gh"), \
             mock.patch.object(MODULE.subprocess, "run"), \
             mock.patch.dict(MODULE.os.environ, {
                 "CODING_REPO_TOKEN": "mgmt",
                 "PRIVATE_REPO_TOKEN": "clone",
                 "FMRL_SECRETS_TOKEN": "sec",
                 "FMRL_RETENTION_HOURS": "12",
             }, clear=True), \
             mock.patch.object(sys, "argv", [
                 "disposable_workspace.py",
                 "--source", "dinilmusick/KONE",
                 "--target", "FMRL-create-1",
                 "--ref", "b" * 40,
                 "--reuse",
                 "--run-id", "run-1",
                 "--state-file", str(state_file),
             ]), \
             contextlib.redirect_stdout(io.StringIO()) as out:
            self.assertEqual(MODULE.main(), 0)
            payload = json.loads(out.getvalue())
            self.assertFalse(payload["reused"])
            self.assertEqual(payload["retention_hours"], 12.0)

        registry = MODULE.WorkspaceRegistry(state_file)
        rec = registry.snapshot()["workspaces"]["dinilmusick/FMRL-create-1"]
        self.assertEqual(rec["lifecycle_state"], "in_use")
        self.assertEqual(rec["active_run_id"], "run-1")
        self.assertEqual(rec["retention_hours"], 12.0)
        self.assertEqual(rec["source_repository"], "dinilmusick/KONE")

    def test_02_workspace_reuse_after_successful_release(self):
        state_file = self._make_state_file()
        registry = MODULE.WorkspaceRegistry(state_file)
        now = MODULE.utc_now()
        registry.transaction(lambda s: s["workspaces"].__setitem__("dinilmusick/FMRL-reuse-1", {
            "repository": "dinilmusick/FMRL-reuse-1",
            "owner": "dinilmusick",
            "account_alias": "DEFAULT",
            "source_repository": "dinilmusick/KONE",
            "purpose": "ci",
            "public": True,
            "security_config_hash": MODULE.WORKFLOW_SHA256,
            "secret_scope_isolated": True,
            "lifecycle_state": "active",
            "created_at": MODULE.format_iso(now - timedelta(hours=1)),
            "expires_at": MODULE.format_iso(now + timedelta(hours=23)),
            "retention_hours": 24.0,
            "active_run_id": None,
        }))

        encoded_wf = base64.b64encode(MODULE.WORKFLOW.encode()).decode()
        created_repos = []

        def fake_api(path, bearer, method="GET", payload=None):
            if path == "/user":
                return {"login": "dinilmusick"}
            if path == "/repos/dinilmusick/KONE":
                return {"full_name": "dinilmusick/KONE", "private": True, "default_branch": "main"}
            if path == "/user/repos" and method == "POST":
                created_repos.append(payload["name"])
                return {"full_name": f"dinilmusick/{payload['name']}"}
            if path == "/repos/dinilmusick/FMRL-reuse-1":
                return {
                    "full_name": "dinilmusick/FMRL-reuse-1",
                    "private": False,
                    "owner": {"login": "dinilmusick"},
                    "html_url": "https://github.com/dinilmusick/FMRL-reuse-1",
                }
            if path.startswith("/repos/dinilmusick/FMRL-reuse-1/contents/.github/workflows/atax-private-ci.yml"):
                return {"encoding": "base64", "content": encoded_wf}
            return None

        with mock.patch.object(MODULE, "api", side_effect=fake_api), \
             mock.patch.object(MODULE.shutil, "which", return_value="/usr/bin/gh"), \
             mock.patch.object(MODULE.subprocess, "run"), \
             mock.patch.dict(MODULE.os.environ, {
                 "CODING_REPO_TOKEN": "mgmt",
                 "PRIVATE_REPO_TOKEN": "clone",
                 "FMRL_SECRETS_TOKEN": "sec",
             }, clear=True), \
             mock.patch.object(sys, "argv", [
                 "disposable_workspace.py",
                 "--source", "dinilmusick/KONE",
                 "--ref", "c" * 40,
                 "--reuse",
                 "--retention-hours", "24",
                 "--run-id", "run-2",
                 "--state-file", str(state_file),
             ]), \
             contextlib.redirect_stdout(io.StringIO()) as out:
            self.assertEqual(MODULE.main(), 0)
            payload = json.loads(out.getvalue())
            self.assertTrue(payload["reused"])
            self.assertEqual(payload["disposable_repository"], "dinilmusick/FMRL-reuse-1")
            self.assertEqual(created_repos, [])

    def test_03_retention_expiry_triggers_cleanup_and_404_verification(self):
        state_file = self._make_state_file()
        registry = MODULE.WorkspaceRegistry(state_file)
        now = MODULE.utc_now()
        registry.transaction(lambda s: s["workspaces"].__setitem__("dinilmusick/FMRL-expired-1", {
            "repository": "dinilmusick/FMRL-expired-1",
            "owner": "dinilmusick",
            "account_alias": "PERSONAL",
            "source_repository": "dinilmusick/KONE",
            "purpose": "ci",
            "public": True,
            "security_config_hash": MODULE.WORKFLOW_SHA256,
            "secret_scope_isolated": True,
            "lifecycle_state": "active",
            "created_at": MODULE.format_iso(now - timedelta(hours=50)),
            "expires_at": MODULE.format_iso(now - timedelta(hours=2)),
            "retention_hours": 48.0,
            "active_run_id": None,
        }))

        deleted = []

        def fake_api(path, bearer, method="GET", payload=None):
            if path == "/user":
                return {"login": "dinilmusick"}
            if path.startswith("/user/repos?"):
                return [{"name": "FMRL-expired-1", "full_name": "dinilmusick/FMRL-expired-1", "private": False, "owner": {"login": "dinilmusick"}}]
            if path == "/repos/dinilmusick/FMRL-expired-1" and method == "DELETE":
                deleted.append(path)
                return None
            if path == "/repos/dinilmusick/FMRL-expired-1" and method == "GET":
                if deleted:
                    raise RuntimeError("GitHub API GET operation failed (HTTP 404); target redacted")
                return {"full_name": "dinilmusick/FMRL-expired-1", "private": False}
            return None

        not_found = urllib.error.HTTPError("https://api.github.com/repos/dinilmusick/FMRL-expired-1", 404, "Not Found", {}, None)
        with mock.patch.object(MODULE, "api", side_effect=fake_api), \
             mock.patch.object(MODULE.request, "urlopen", side_effect=not_found):
            res = MODULE.cleanup_expired_and_abandoned(
                "mgmt", "PERSONAL", registry, independent_token="indep-reader", now=now
            )
        self.assertEqual(res["deleted"], ["dinilmusick/FMRL-expired-1"])
        self.assertEqual(res["failed"], [])
        rec = registry.snapshot()["workspaces"]["dinilmusick/FMRL-expired-1"]
        self.assertEqual(rec["lifecycle_state"], "retired")
        self.assertTrue(rec["cleanup_verified"])

    def test_04_concurrent_provisioning_never_corrupts_shared_workspace(self):
        state_file = self._make_state_file()
        registry = MODULE.WorkspaceRegistry(state_file)
        now = MODULE.utc_now()
        registry.transaction(lambda s: s["workspaces"].__setitem__("dinilmusick/FMRL-shared-1", {
            "repository": "dinilmusick/FMRL-shared-1",
            "owner": "dinilmusick",
            "account_alias": "DEFAULT",
            "source_repository": "dinilmusick/KONE",
            "purpose": "ci",
            "public": True,
            "security_config_hash": MODULE.WORKFLOW_SHA256,
            "secret_scope_isolated": True,
            "lifecycle_state": "active",
            "created_at": MODULE.format_iso(now - timedelta(minutes=10)),
            "expires_at": MODULE.format_iso(now + timedelta(hours=47)),
            "retention_hours": 48.0,
            "active_run_id": None,
        }))

        claimed = []
        lock = threading.Lock()

        def worker(run_id: str):
            res = MODULE._select_reusable_candidate(
                registry,
                owner="dinilmusick",
                account_alias="DEFAULT",
                source_repository="dinilmusick/KONE",
                purpose="ci",
                run_id=run_id,
                lease_ttl_seconds=3600,
                now=now,
            )
            with lock:
                claimed.append((run_id, res["repository"] if res else None))

        t1 = threading.Thread(target=worker, args=("run-A",))
        t2 = threading.Thread(target=worker, args=("run-B",))
        t1.start()
        t2.start()
        t1.join()
        t2.join()

        winners = [item for item in claimed if item[1] is not None]
        losers = [item for item in claimed if item[1] is None]
        self.assertEqual(len(winners), 1)
        self.assertEqual(len(losers), 1)

    def test_05_exact_sha_enforcement_rejects_branches_and_short_shas(self):
        for bad_ref in ("main", "HEAD", "a" * 39, "g" * 40, "A" * 40):
            with mock.patch.object(MODULE, "api", return_value={"full_name": "dinilmusick/KONE", "private": True, "default_branch": "main"}), \
                 mock.patch.dict(MODULE.os.environ, {
                     "CODING_REPO_TOKEN": "mgmt",
                     "PRIVATE_REPO_TOKEN": "clone",
                     "FMRL_SECRETS_TOKEN": "sec",
                 }, clear=True), \
                 mock.patch.object(sys, "argv", [
                     "disposable_workspace.py",
                     "--source", "dinilmusick/KONE",
                     "--ref", bad_ref,
                 ]):
                with self.assertRaises(SystemExit):
                    MODULE.main()

    def test_06_private_source_isolation_blocks_cross_source_workspace_reuse(self):
        now = MODULE.utc_now()
        record = {
            "repository": "dinilmusick/FMRL-kone-only",
            "owner": "dinilmusick",
            "account_alias": "PERSONAL",
            "source_repository": "dinilmusick/KONE",
            "purpose": "ci",
            "public": True,
            "security_config_hash": MODULE.WORKFLOW_SHA256,
            "secret_scope_isolated": True,
            "lifecycle_state": "active",
            "expires_at": MODULE.format_iso(now + timedelta(hours=10)),
            "active_run_id": None,
        }
        self.assertTrue(MODULE.is_workspace_compatible(
            record, owner="dinilmusick", account_alias="PERSONAL",
            source_repository="dinilmusick/KONE", purpose="ci", now=now,
        ))
        self.assertFalse(MODULE.is_workspace_compatible(
            record, owner="dinilmusick", account_alias="PERSONAL",
            source_repository="dinilmusick/Luth", purpose="ci", now=now,
        ))

    def test_07_secret_isolation_and_tampered_workflow_rejected(self):
        encoded_tampered = base64.b64encode(b"name: tampered\n").decode()

        def fake_api(path, bearer, method="GET", payload=None):
            if path == "/repos/dinilmusick/FMRL-tampered":
                return {"full_name": "dinilmusick/FMRL-tampered", "private": False, "owner": {"login": "dinilmusick"}}
            if path.startswith("/repos/dinilmusick/FMRL-tampered/contents/.github/workflows/atax-private-ci.yml"):
                return {"encoding": "base64", "content": encoded_tampered}
            return None

        with mock.patch.object(MODULE, "api", side_effect=fake_api):
            self.assertFalse(MODULE.verify_live_workspace_for_reuse(
                "dinilmusick/FMRL-tampered", owner="dinilmusick", bearer="mgmt"
            ))

    def test_08_failed_ci_execution_forces_deletion_and_404_verification(self):
        state_file = self._make_state_file()
        registry = MODULE.WorkspaceRegistry(state_file)
        now = MODULE.utc_now()
        registry.transaction(lambda s: s["workspaces"].__setitem__("dinilmusick/FMRL-fail-1", {
            "repository": "dinilmusick/FMRL-fail-1",
            "owner": "dinilmusick",
            "account_alias": "PERSONAL",
            "source_repository": "dinilmusick/KONE",
            "purpose": "ci",
            "public": True,
            "security_config_hash": MODULE.WORKFLOW_SHA256,
            "secret_scope_isolated": True,
            "lifecycle_state": "in_use",
            "created_at": MODULE.format_iso(now),
            "expires_at": MODULE.format_iso(now + timedelta(hours=48)),
            "retention_hours": 48.0,
            "active_run_id": "run-fail",
        }))

        deleted = []

        def fake_api(path, bearer, method="GET", payload=None):
            if path == "/repos/dinilmusick/FMRL-fail-1" and method == "DELETE":
                deleted.append(path)
                return None
            if path == "/repos/dinilmusick/FMRL-fail-1" and method == "GET":
                if deleted:
                    raise RuntimeError("GitHub API GET operation failed (HTTP 404); target redacted")
                return {"full_name": "dinilmusick/FMRL-fail-1", "private": False}
            return None

        not_found = urllib.error.HTTPError("https://api.github.com/repos/dinilmusick/FMRL-fail-1", 404, "Not Found", {}, None)
        with mock.patch.object(MODULE, "api", side_effect=fake_api), \
             mock.patch.object(MODULE.request, "urlopen", side_effect=not_found):
            res = MODULE.release_workspace(
                "dinilmusick/FMRL-fail-1", run_id="run-fail", bearer="mgmt",
                registry=registry, outcome="failure", now=now,
            )
        self.assertTrue(res["deleted"])
        self.assertTrue(res["cleanup_verified"])
        self.assertFalse(res["retained"])

    def test_09_failed_cleanup_marks_cleanup_failed_and_raises(self):
        state_file = self._make_state_file()
        registry = MODULE.WorkspaceRegistry(state_file)
        now = MODULE.utc_now()
        registry.transaction(lambda s: s["workspaces"].__setitem__("dinilmusick/FMRL-stuck-1", {
            "repository": "dinilmusick/FMRL-stuck-1",
            "owner": "dinilmusick",
            "account_alias": "PERSONAL",
            "source_repository": "dinilmusick/KONE",
            "purpose": "ci",
            "public": True,
            "security_config_hash": MODULE.WORKFLOW_SHA256,
            "secret_scope_isolated": True,
            "lifecycle_state": "expired",
            "expires_at": MODULE.format_iso(now - timedelta(hours=1)),
            "active_run_id": None,
        }))

        def fake_api(path, bearer, method="GET", payload=None):
            if path == "/user":
                return {"login": "dinilmusick"}
            if path.startswith("/user/repos?"):
                return [{"name": "FMRL-stuck-1", "full_name": "dinilmusick/FMRL-stuck-1", "private": False}]
            if method == "DELETE":
                raise RuntimeError("GitHub API DELETE operation failed (HTTP 500); target redacted")
            return None

        with mock.patch.object(MODULE, "api", side_effect=fake_api):
            with self.assertRaisesRegex(RuntimeError, "FMRL cleanup verification failed"):
                MODULE.cleanup_expired_and_abandoned("mgmt", "PERSONAL", registry, now=now)
        rec = registry.snapshot()["workspaces"]["dinilmusick/FMRL-stuck-1"]
        self.assertEqual(rec["lifecycle_state"], "cleanup_failed")
        self.assertFalse(rec["cleanup_verified"])

    def test_10_independent_deletion_verification_rejects_403_without_independent_404(self):
        rate_limited = urllib.error.HTTPError(
            "https://api.github.com/repos/dinilmusick/FMRL-rate-1", 403, "Forbidden", {}, None
        )
        with mock.patch.object(MODULE.request, "urlopen", side_effect=rate_limited):
            with self.assertRaisesRegex(RuntimeError, "Independent FMRL deletion check failed: HTTP 403"):
                MODULE.verify_deleted_public_bridge("dinilmusick/FMRL-rate-1")

        with mock.patch.object(MODULE.request, "urlopen", side_effect=rate_limited), \
             mock.patch.object(MODULE, "api", side_effect=RuntimeError("GitHub API GET operation failed (HTTP 404); target redacted")):
            MODULE.verify_deleted_public_bridge(
                "dinilmusick/FMRL-rate-1", independent_token="indep-reader", pre_deleted_confirmed=True
            )

    def test_11_retry_and_recovery_discovers_abandoned_and_expired_lease_workspaces(self):
        state_file = self._make_state_file()
        registry = MODULE.WorkspaceRegistry(state_file)
        now = MODULE.utc_now()
        registry.transaction(lambda s: s["workspaces"].__setitem__("dinilmusick/FMRL-crashed-1", {
            "repository": "dinilmusick/FMRL-crashed-1",
            "owner": "dinilmusick",
            "account_alias": "PERSONAL",
            "source_repository": "dinilmusick/KONE",
            "purpose": "ci",
            "public": True,
            "security_config_hash": MODULE.WORKFLOW_SHA256,
            "secret_scope_isolated": True,
            "lifecycle_state": "in_use",
            "expires_at": MODULE.format_iso(now + timedelta(hours=20)),
            "active_run_id": "crashed-run",
            "lease_expires_at": MODULE.format_iso(now - timedelta(minutes=5)),
        }))

        def fake_api(path, bearer, method="GET", payload=None):
            if path == "/user":
                return {"login": "dinilmusick"}
            if path.startswith("/user/repos?"):
                return [
                    {"name": "FMRL-crashed-1", "full_name": "dinilmusick/FMRL-crashed-1", "private": False},
                    {"name": "FMRL-untracked-9", "full_name": "dinilmusick/FMRL-untracked-9", "private": False},
                ]
            return None

        with mock.patch.object(MODULE, "api", side_effect=fake_api):
            found = MODULE.discover_workspaces("mgmt", "PERSONAL", registry=registry, now=now)
        states = {w["repository"]: w["lifecycle_state"] for w in found["workspaces"]}
        self.assertEqual(states["dinilmusick/FMRL-crashed-1"], "abandoned")
        self.assertEqual(states["dinilmusick/FMRL-untracked-9"], "abandoned")

    def test_12_multiple_github_accounts_resolution_and_isolation(self):
        env = {
            "GH_KEY_PERSONAL": "tok-personal",
            "GH_KEY_WORK": "tok-work",
            "FMRL_SECRETS_TOKEN_PERSONAL": "sec-personal",
            "FMRL_SECRETS_TOKEN_WORK": "sec-work",
        }
        self.assertEqual(MODULE.list_configured_github_accounts(env), ["PERSONAL", "WORK"])
        with self.assertRaisesRegex(SystemExit, "Specify --account"):
            MODULE.resolve_account_tokens(None, env)

        personal = MODULE.resolve_account_tokens("PERSONAL", env)
        work = MODULE.resolve_account_tokens("WORK", env)
        self.assertEqual(personal["management_token"], "tok-personal")
        self.assertEqual(work["management_token"], "tok-work")
        self.assertEqual(personal["secrets_token"], "sec-personal")
        self.assertEqual(work["secrets_token"], "sec-work")

        now = MODULE.utc_now()
        rec = {
            "repository": "dinilmusick/FMRL-personal-1",
            "owner": "dinilmusick",
            "account_alias": "PERSONAL",
            "source_repository": "dinilmusick/KONE",
            "purpose": "ci",
            "public": True,
            "security_config_hash": MODULE.WORKFLOW_SHA256,
            "secret_scope_isolated": True,
            "lifecycle_state": "active",
            "expires_at": MODULE.format_iso(now + timedelta(hours=10)),
            "active_run_id": None,
        }
        self.assertFalse(MODULE.is_workspace_compatible(
            rec, owner="dinilmusick", account_alias="WORK",
            source_repository="dinilmusick/KONE", purpose="ci", now=now,
        ))

    def test_frnes_diagnostic_is_only_after_failed_mandatory_verify(self):
        workflow = (ROOT / "disposable_workspace.py").read_text()
        assert "if (r.status !== 0) {" in workflow
        assert "name === 'validate:api' && p.name === 'frnes'" in workflow
        assert "scripts['validate:diagnostic'] === 'node scripts/frnes-validate-skipo.mjs'" in workflow
        assert "throw new Error('Direct CI failed: '+name+' exit='+r.status)" in workflow
        assert "FMRL Skipo migration categories:" in workflow
        assert "rm -f /tmp/fmrl-direct-raw.log" in workflow
        assert "console.log('FMRL Frnes diagnostic state: '+state)" in workflow

    def test_frnes_skipo_status_classes_are_fixed_and_public_safe(self):
        source = (ROOT / "disposable_workspace.py").read_text()
        for category in (
            "'independent-unclassified'", "'environment-failed'",
            "'dependency-failed'", "'policy-not-compliant'",
            "'semantic-not-compliant'", "'cli-exit-nonzero'",
            "'root-not-ok'",
        ):
            self.assertIn(category, source)
        self.assertIn("items.intersection(allowed_categories)", source)
        self.assertIn("FMRL Skipo migration categories:", source)

    def test_frnes_diagnostic_state_receipt_is_fixed_and_nonsecret(self):
        runner = (ROOT / "disposable_workspace.py").read_text()
        controller = (ROOT.parent.parent / ".github/workflows/private-repo-ci.yml").read_text()
        self.assertIn("FMRL Frnes diagnostic state:", runner)
        self.assertIn("FMRL Frnes diagnostic state:", controller)
        self.assertIn("stdio:['ignore','pipe','pipe']", runner)
        self.assertIn("maxBuffer:16*1024*1024", runner)
        self.assertIn("allowed_states={'spawn-error','process-unavailable'", runner)
        self.assertIn("state=receipts[-1] if receipts", runner)
        self.assertIn("throw new Error('Direct CI failed: '+name+' exit='+r.status)", runner)

    def test_typescript_location_receipts_are_fixed_format_redacted_and_bounded(self):
        runner = (ROOT / "disposable_workspace.py").read_text()
        controller = (ROOT.parent.parent / ".github/workflows/private-repo-ci.yml").read_text()
        self.assertIn("FMRL TypeScript locations:", runner)
        self.assertIn("FMRL TypeScript locations:", controller)
        self.assertIn("(TS[0-9]{4}) (.{1,180})$", runner)
        self.assertIn("len(relayed)>=8", runner)
        self.assertIn("'[redacted]'", runner)

    def test_frnes_verifier_exception_class_receipt_is_closed_enum(self):
        runner = (ROOT / "disposable_workspace.py").read_text()
        controller = (ROOT.parent.parent / ".github/workflows/private-repo-ci.yml").read_text()
        self.assertIn("FMRL Frnes verifier JSON:", runner)
        self.assertIn("FMRL Frnes exception class:", runner)
        self.assertIn("FMRL Frnes verifier JSON:", controller)
        self.assertIn("FMRL Frnes exception class:", controller)
        self.assertIn("['exec','skipo','verify','.']", runner)
        self.assertIn("fixedTypes=new Set(['FileNotFoundError'", runner)
        self.assertIn("allowed_errors={'FileNotFoundError'", runner)
        self.assertIn("fixedTypes.has(code)?code:'none'", runner)

    def test_skipo_rule_diagnostics_are_bounded_public_identifiers(self):
        runner = (ROOT / "disposable_workspace.py").read_text()
        controller = (ROOT.parent.parent / ".github/workflows/private-repo-ci.yml").read_text()
        self.assertIn("approved={", runner)
        self.assertIn("SKIPO_CANONICAL_DEPENDENCY_MISMATCH", runner)
        self.assertIn("seen.intersection(approved)", runner)
        self.assertIn("FMRL Skipo rule IDs:", runner)
        self.assertIn("FMRL Skipo rule IDs:", controller)
        self.assertNotIn("print(output)", runner)

    def test_skipo_migration_classes_cannot_expose_target_error_text(self):
        runner = (ROOT / "disposable_workspace.py").read_text()
        controller = (ROOT.parent.parent / ".github/workflows/private-repo-ci.yml").read_text()
        self.assertIn("allowed_categories={", runner)
        self.assertIn("invalid-exact-version", runner)
        self.assertIn("incompatible-range", runner)
        self.assertIn("missing-provider-declaration", runner)
        self.assertIn("items.intersection(allowed_categories)", runner)
        self.assertIn("FMRL Skipo migration categories:", runner)
        self.assertIn("FMRL Skipo migration categories:", controller)
        self.assertNotIn("print(output)", runner)

    def test_private_dependency_migration_categories_are_bounded(self):
        runner = (ROOT / "disposable_workspace.py").read_text()
        controller = (ROOT.parent.parent / ".github/workflows/private-repo-ci.yml").read_text()
        self.assertIn("migration_signatures={", runner)
        self.assertIn("'installed-lock-mismatch'", runner)
        self.assertIn("'missing-provider-contract'", runner)
        self.assertIn("FMRL dependency migration categories:", runner)
        self.assertIn("migration_labels[:8]", runner)
        self.assertIn("FMRL dependency migration categories:", controller)
        self.assertNotIn("print(output)", runner)

    def test_broken_pnpm_lockfile_exposes_only_fixed_cause(self):
        runner = (ROOT / "disposable_workspace.py").read_text()
        controller = (ROOT.parent.parent / ".github/workflows/private-repo-ci.yml").read_text()
        self.assertIn("pnpm_parse_signatures={", runner)
        self.assertIn("ERR_PNPM_BROKEN_LOCKFILE", runner)
        self.assertIn("multiple-documents", runner)
        self.assertIn("FMRL lockfile parse cause:", runner)
        self.assertIn("FMRL lockfile parse cause:", controller)
        self.assertNotIn("mark.group", runner)
        self.assertNotIn("print(output)", runner)

    def test_skipo_public_policy_and_semantic_codes_are_explicitly_allowlisted(self):
        runner = (ROOT / "disposable_workspace.py").read_text()
        self.assertIn("'SEM105'", runner)
        self.assertIn("'SKP-POL-OWN-KLOKS'", runner)
        self.assertIn("SKP-POL-[A-Z0-9-]+|SEM[0-9]{3}", runner)
        self.assertIn("seen.intersection(approved)", runner)
        self.assertNotIn("print(output)", runner)


if __name__ == "__main__":
    unittest.main()
