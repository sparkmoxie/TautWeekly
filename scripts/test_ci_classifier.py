#!/usr/bin/env python3
"""Positive and negative fixtures for the conservative CI path classifier."""

from __future__ import annotations

import unittest
from pathlib import Path

from ci_classifier import GATES, classify_paths


class ClassifierTests(unittest.TestCase):
    def assert_gates(self, paths: list[str], selected: set[str], absent: set[str] | None = None):
        result = classify_paths(paths)
        self.assertEqual({gate for gate in GATES if result[gate]}, selected)
        for gate in absent or set():
            self.assertFalse(result[gate], f"{gate} unexpectedly selected for {paths}")

    def test_docs_only_selects_pages_without_expensive_validation(self):
        self.assert_gates(
            ["docs/TROUBLESHOOTING.md"],
            {"pages"},
            {"renderer", "package", "installer", "container"},
        )

    def test_agents_only_uses_fast_layer(self):
        self.assert_gates(["AGENTS.md"], set())

    def test_packaged_platform_guide_selects_package_and_pages(self):
        self.assert_gates(["docs/windows/README.md"], {"package", "pages"})

    def test_renderer_runtime_selects_platform_package_and_image_gates(self):
        for name in ["TautWeekly.ps1", "Library-Selection.ps1", "Pick-of-the-Week.ps1"]:
            self.assert_gates(
                [f"platforms/nas-docker/app/{name}"],
                {"powershell", "renderer", "package", "container"},
                {"container_arm64"},
            )
        self.assert_gates(
            ["platforms/nas-docker/app/Manage-Library-Selection.ps1"],
            {"powershell", "package", "container"},
        )

    def test_pick_bundled_asset_and_configuration_validation(self):
        for path in ["platforms/windows/assets/pick-clapper.gif", "platforms/windows/config.example.json", "assets/email-gifs.json"]:
            self.assert_gates([path], {"renderer", "package", "installer"})
        self.assert_gates(["platforms/nas-docker/app/assets-default/pick-star.gif"], {"renderer", "package", "container"})
        self.assert_gates(["docs/examples/pick-of-the-week-mockup.html"], {"pages"})
        self.assert_gates(["scripts/test-pick-newsletter.py"], {"powershell", "renderer"})
        self.assert_gates(["scripts/test-manager-pick-of-the-week.py"], {"powershell", "renderer", "manager"})

    def test_scheduler_does_not_select_full_renderer(self):
        self.assert_gates(
            ["platforms/nas-docker/app/Scheduler.ps1"],
            {"powershell", "package", "container"},
            {"renderer"},
        )

    def test_manager_selects_all_consumers_and_multiarch(self):
        self.assert_gates(
            ["manager/internal/manager/server.go"],
            {"manager", "package", "installer", "container", "container_arm64"},
        )

    def test_gui_preview_sync_selects_manager_and_pages(self):
        self.assert_gates(["scripts/sync-gui-preview.mjs"], {"manager", "pages"})

    def test_title_animation_picker_paths_skip_full_renderer(self):
        paths = [
            "docs/gui-preview/README.md",
            "docs/gui-preview/app.css",
            "docs/gui-preview/app.js",
            "docs/gui-preview/index.html",
            "docs/gui-preview/media/custom-title-action.webp",
            "docs/gui-preview/media/custom-title-birthday.webp",
            "docs/gui-preview/media/custom-title-seerr.webp",
            "docs/gui-preview/mock-api.js",
            "manager/internal/manager/web/app.css",
            "manager/internal/manager/web/app.js",
            "manager/internal/manager/web/media/custom-title-action.webp",
            "manager/internal/manager/web/media/custom-title-birthday.webp",
            "manager/internal/manager/web/media/custom-title-seerr.webp",
            "manager/internal/manager/web/precompressed/app.css.br",
            "manager/internal/manager/web/precompressed/app.css.gz",
            "manager/internal/manager/web/precompressed/app.js.br",
            "manager/internal/manager/web/precompressed/app.js.gz",
            "manager/internal/manager/web/precompressed/manifest.json",
            "scripts/sync-gui-preview.mjs",
            "scripts/test-manager-accessibility.py",
        ]
        self.assert_gates(paths, {"manager", "package", "installer", "container", "container_arm64", "pages"})

    def test_picker_mixed_with_renderer_inputs_keeps_renderer_validation(self):
        picker_paths = [
            "manager/internal/manager/web/media/custom-title-action.webp",
            "docs/gui-preview/media/custom-title-action.webp",
            "scripts/sync-gui-preview.mjs",
        ]
        expected = {"renderer", "manager", "package", "installer", "container", "container_arm64", "pages"}
        for renderer_path in ["templates/tautweekly.xml", "platforms/windows/assets/custom-title-action.gif"]:
            with self.subTest(renderer_path=renderer_path):
                self.assert_gates(picker_paths + [renderer_path], expected)
        self.assert_gates(picker_paths + ["scripts/test-sendall-recipient-policy.ps1"], expected | {"powershell"})
        self.assert_gates(picker_paths + ["scripts/build-releases.ps1"], set(GATES))

    def test_household_manager_files_select_consumers(self):
        self.assert_gates(
            ["manager/internal/manager/household.go", "manager/internal/manager/household_test.go"],
            {"manager", "package", "installer", "container", "container_arm64"},
            {"renderer"},
        )

    def test_checkout_attributes_select_every_build_consumer(self):
        self.assert_gates([".gitattributes"], set(GATES))

    def test_container_smoke_helper_selects_packaged_mac_consumer(self):
        self.assert_gates(["scripts/test-container-image.sh"], {"package", "compose", "container", "container_arm64"})

    def test_packaged_compose_parser_selects_package_and_configuration_only(self):
        self.assert_gates(
            ["scripts/test-packaged-compose.sh"], {"package", "compose"},
            {"powershell", "renderer", "manager", "installer", "container", "container_arm64", "pages"},
        )

    def test_release_workflow_selects_packaged_compose_validation(self):
        self.assert_gates(
            [".github/workflows/release.yml"],
            {"manager", "package", "installer", "compose", "container", "container_arm64"},
            {"powershell", "renderer", "pages"},
        )

    def test_published_smoke_workflow_stays_manual(self):
        for path in [".github/workflows/published-smoke.yml", "scripts/test-published-windows-upgrade.ps1"]:
            self.assert_gates([path], set())

    def test_runtime_log_tests_select_service_consumers(self):
        self.assert_gates(["scripts/test-runtime-logs.ps1"], {"powershell", "package", "container", "container_arm64"})

    def test_container_candidate_helpers_select_multiarch_publication(self):
        for path in ["scripts/container-candidate.py", "scripts/test-container-candidate.py"]:
            self.assert_gates([path], {"container", "container_arm64"})

    def test_email_optimization_tests_require_renderer_validation(self):
        for path in ["scripts/test-email-optimizations.ps1", "scripts/test-email-size-budgets.py", "scripts/test-smtp-streaming.ps1"]:
            self.assert_gates([path], {"powershell", "renderer"})

    def test_static_compressor_selects_every_manager_consumer(self):
        self.assert_gates(["scripts/precompress-manager-assets.mjs"], {"manager", "package", "installer", "container", "container_arm64"})

    def test_release_input_tests_select_artifact_validation(self):
        self.assert_gates(["scripts/test-release-package-inputs.ps1"], {"powershell", "renderer", "package", "installer"})

    def test_status_polling_test_is_in_fast_layer(self):
        self.assert_gates(["scripts/test-manager-status-polling.mjs"], set())

    def test_tautulli_compatibility_regressions_select_renderer(self):
        for path in ["scripts/test-tautulli-archives.ps1", "scripts/test-tautulli-history-window.ps1", "scripts/test-support/assert-history-date-sql.py", "scripts/test-tautulli-api-artwork.ps1"]:
            self.assert_gates([path], {"powershell", "renderer"})
        self.assert_gates(["scripts/test-manager-archive-policy.mjs"], set())

    def test_native_linux_installer_test_selects_package_only(self):
        self.assert_gates(["scripts/test-linux-installer.py"], {"package"})

    def test_installer_does_not_select_renderer_or_container(self):
        self.assert_gates(
            ["installer/cmd/tautweekly-setup/main.go"],
            {"package", "installer"},
            {"renderer", "container"},
        )

    def test_compose_only_does_not_select_image_build(self):
        self.assert_gates(
            ["platforms/nas-docker/compose.yaml"],
            {"package", "compose"},
            {"renderer", "container"},
        )

    def test_dockerfile_selects_multiarch_image(self):
        self.assert_gates(
            ["platforms/nas-docker/Dockerfile"],
            {"package", "container", "container_arm64"},
        )

    def test_ci_workflow_change_fails_closed_to_every_gate(self):
        self.assert_gates([".github/workflows/ci.yml"], set(GATES))

    def test_release_history_validator_stays_in_the_fast_layer(self):
        self.assert_gates(["scripts/validate-release-history.ps1"], set())

    def test_unknown_executable_input_fails_closed(self):
        for path in ["tools/new-build-helper.py", "scripts/sync-other-preview.mjs"]:
            with self.subTest(path=path):
                self.assert_gates([path], set(GATES) - {"pages"})

    def test_classifier_changes_select_every_gate(self):
        for path in ["scripts/ci_classifier.py", "scripts/test_ci_classifier.py"]:
            with self.subTest(path=path):
                self.assert_gates([path], set(GATES))

    def test_release_builder_selects_every_payload_consumer(self):
        self.assert_gates(["scripts/build-releases.ps1"], set(GATES) - {"pages"})

    def test_artifact_contracts_select_render_and_install_validation(self):
        self.assert_gates(["scripts/test-release-artifacts.ps1"], {"powershell", "renderer", "package", "installer"}, {"container", "pages"})

    def test_docker_context_privacy_selects_multiarch(self):
        self.assert_gates(["platforms/nas-docker/Dockerfile.dockerignore"], {"package", "container", "container_arm64"}, {"renderer"})

    def test_manual_scopes_are_explicit(self):
        self.assertFalse(any(classify_paths(["manager/go.mod"], "fast").values()))
        self.assertTrue(all(classify_paths(["AGENTS.md"], "full").values()))


class WorkflowContractTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.ci = Path(".github/workflows/ci.yml").read_text(encoding="utf-8")
        cls.container = Path(".github/workflows/container.yml").read_text(encoding="utf-8")
        cls.pages = Path(".github/workflows/pages.yml").read_text(encoding="utf-8")
        cls.release = Path(".github/workflows/release.yml").read_text(encoding="utf-8")
        cls.published_smoke = Path(".github/workflows/published-smoke.yml").read_text(encoding="utf-8")

    def test_fingerprinted_web_manifests_have_fixed_checkout_bytes(self):
        attributes = Path(".gitattributes").read_text(encoding="utf-8")
        self.assertIn("*.webmanifest text eol=lf", attributes)

    def test_ci_events_are_pr_main_and_manual_only(self):
        on_block = self.ci.split("\npermissions:", 1)[0]
        self.assertRegex(on_block, r"(?m)^  pull_request:\s*$")
        self.assertRegex(on_block, r"(?m)^  push:\n    branches: \[main\]$")
        self.assertRegex(on_block, r"(?m)^  workflow_dispatch:\s*$")
        self.assertNotIn("tags:", on_block)
        self.assertNotIn("paths:", on_block)

    def test_required_aggregate_is_stable_and_fail_closed(self):
        required = self.ci.split("\n  required:", 1)[1].split(
            "\n  publish-edge-container:", 1
        )[0]
        self.assertIn("\n    name: required\n", required)
        self.assertIn("\n    if: always()\n", required)
        for dependency in (
            "provenance",
            "classify",
            "fast",
            "fast-windows-powershell",
            "powershell-runtime-unix",
            "powershell-runtime-windows",
            "renderer-unix",
            "renderer-windows",
            "manager",
            "package",
            "installer",
            "compose",
            "container-validation",
        ):
            self.assertIn(f"      - {dependency}\n", required)
        self.assertIn(
            "ci-provenance-pr-${{ github.event.pull_request.number }}"
            "-base-${{ github.event.pull_request.base.sha }}"
            "-head-${{ github.event.pull_request.head.sha }}",
            required,
        )
        self.assertIn("> ci-provenance.txt", required)
        self.assertIn("path: ci-provenance.txt", required)

    def test_expensive_renderer_runs_once_and_only_in_selected_gate(self):
        self.assertEqual(self.ci.count("test-newsletter-integration.ps1"), 1)
        self.assertRegex(
            self.ci,
            r"renderer-windows:[\s\S]+needs\.classify\.outputs\.renderer == 'true'"
            r"[\s\S]+test-newsletter-integration\.ps1",
        )
        self.assertNotIn("test-newsletter-integration.ps1", self.release)

    def test_publication_workflows_have_no_direct_push_or_pr_trigger(self):
        for workflow in (self.container, self.pages):
            on_block = workflow.split("\npermissions:", 1)[0]
            if "\njobs:" in on_block:
                on_block = on_block.split("\njobs:", 1)[0]
            self.assertNotRegex(on_block, r"(?m)^  push:")
            self.assertNotRegex(on_block, r"(?m)^  pull_request:")
            self.assertRegex(on_block, r"(?m)^  workflow_call:")
        self.assertNotIn("\n    permissions:", self.container)

    def test_published_smoke_uses_manual_read_only_release_bytes(self):
        self.assertRegex(self.published_smoke, r"(?m)^on:\n  workflow_dispatch:")
        self.assertNotRegex(self.published_smoke, r"(?m)^  (push|pull_request|release|workflow_call):")
        self.assertRegex(self.published_smoke, r"(?m)^permissions:\n  contents: read\n")
        self.assertNotRegex(self.published_smoke, r"(?m)^ +\w[\w-]*: write\s*$")
        self.assertIn('gh release download "$RELEASE_TAG"', self.published_smoke)
        self.assertIn("test-release-artifacts.ps1 -DistPath", self.published_smoke)
        self.assertIn("test-windows-installer.ps1", self.published_smoke)
        self.assertIn("test-published-windows-upgrade.ps1", self.published_smoke)
        self.assertIn("ubuntu-24.04-arm", self.published_smoke)
        self.assertIn('ghcr.io/sparkmoxie/tautweekly@$PLATFORM_DIGEST', self.published_smoke)
        self.assertRegex(self.published_smoke, r"vmactions/freebsd-vm@[0-9a-f]{40}\b")

    def test_main_publications_run_after_successful_aggregate_with_skipped_gates(self):
        publish = self.ci.split("\n  publish-edge-container:", 1)[1].split(
            "\n  deploy-pages:", 1
        )[0]
        pages = self.ci.split("\n  deploy-pages:", 1)[1]
        for block, selected in ((publish, "container"), (pages, "pages")):
            self.assertIn("if: always() &&", block)
            self.assertIn("needs.required.result == 'success'", block)
            self.assertIn(
                f"needs.classify.outputs.{selected} == 'true'",
                block,
            )

    def test_release_is_tag_only_and_requires_green_exact_commit(self):
        on_block = self.release.split("\npermissions:", 1)[0]
        self.assertIn("      - 'v*.*.*'", on_block)
        self.assertIn("Release history, version, and CI provenance", self.release)
        self.assertIn("check_name: 'required'", self.release)
        self.assertIn(
            "./scripts/validate-release-history.ps1 -Version $version", self.release
        )
        self.assertNotIn(
            "(Get-Content -LiteralPath $file.FullName -Raw).Trim() -ne $version",
            self.release,
        )
        self.assertIn("./scripts/validate-release-history.ps1", self.ci)
        self.assertEqual(self.release.count("./scripts/build-releases.ps1"), 1)
        self.assertNotIn("./scripts/validate-repository.ps1", self.release)

    def test_generated_mac_runtime_profile_is_checked_in_the_package_only(self):
        self.assertNotIn(
            "test -x platforms/mac-docker/app/bin/runtime-profile.sh", self.ci
        )
        self.assertIn(
            "tar -tvzf dist/TautWeekly-mac-docker.tar.gz "
            "TautWeekly-mac-docker/app/bin/runtime-profile.sh | grep -q '^-rwx'",
            self.ci,
        )

    def test_generated_compose_is_parsed_after_the_single_candidate_build(self):
        for workflow in (self.ci, self.release):
            self.assertEqual(workflow.count("bash ./scripts/test-packaged-compose.sh"), 1)
            self.assertLess(workflow.index("run: ./scripts/build-releases.ps1"),
                            workflow.index("bash ./scripts/test-packaged-compose.sh"))


if __name__ == "__main__":
    unittest.main()
