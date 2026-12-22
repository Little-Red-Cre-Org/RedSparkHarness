#!/usr/bin/env python3
"""Stage and build one Python wheel at the repository version."""

from __future__ import annotations

import argparse
import email
import json
import os
import re
import shutil
import stat
import subprocess
import tempfile
import zipfile
from pathlib import Path


ROOT = Path(__file__).resolve().parents[3]
SDK_DISTRIBUTION = "redspark-harness-sdk"
RUNTIME_DISTRIBUTION = "redspark-harness-runtime-bin"
RUNTIME_MODULE = "redspark_harness_runtime"
RUNTIME_METADATA_FILENAME = "redspark-harness-runtime.json"
PLATFORM_MANIFEST = ROOT / "rsh" / "Programs" / "SDK" / "python" / "sdk-runtime" / "platforms.json"


def load_platforms(path: Path = PLATFORM_MANIFEST) -> dict[str, tuple[str, str]]:
    """Load the release platform tag and executable pairs from the build manifest."""
    try:
        payload = json.loads(path.read_text())
    except (OSError, json.JSONDecodeError) as error:
        raise ValueError(f"could not read runtime platform manifest from {path}") from error
    if not isinstance(payload, dict) or not payload:
        raise ValueError(f"{path} must contain a non-empty platform object")
    platforms: dict[str, tuple[str, str]] = {}
    for name, raw in payload.items():
        if (
            not isinstance(name, str)
            or not isinstance(raw, dict)
            or set(raw) != {"tag", "executable"}
            or not isinstance(raw["tag"], str)
            or not isinstance(raw["executable"], str)
        ):
            raise ValueError(f"{path} platform entries must contain string tag and executable fields")
        platforms[name] = (raw["tag"], raw["executable"])
    return platforms


PLATFORMS = load_platforms()


def runtime_filenames(executable_name: str) -> tuple[str, ...]:
    """Return the exact platform payload names for one runtime executable."""
    if executable_name.endswith(".exe"):
        return (executable_name, f"{executable_name.removesuffix('.exe')}-rg.exe")
    names = (executable_name, f"{executable_name}-rg")
    return (*names, f"{executable_name}-spawn-helper") if "-macos-" in executable_name else names


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--package", choices=("sdk", "runtime"), required=True)
    parser.add_argument(
        "--tag",
        help="optional python-v<repository-version> release tag; it must match package.json",
    )
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--platform", choices=tuple(PLATFORMS))
    parser.add_argument("--runtime-exe", type=Path)
    args = parser.parse_args()
    version = repository_version()
    validate_release_tag(args.tag, version)
    # Wheels carry the PEP 440 spelling; the tag keeps the repository spelling.
    wheel_version = pep440_version(version)
    if args.package == "runtime" and (args.platform is None or args.runtime_exe is None):
        parser.error("runtime builds require --platform and --runtime-exe")
    if args.package == "sdk" and (args.platform is not None or args.runtime_exe is not None):
        parser.error("SDK builds do not accept --platform or --runtime-exe")

    output_dir = args.output_dir.resolve()
    output_dir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="dsh-python-release-") as temporary:
        staging = Path(temporary) / args.package
        if args.package == "sdk":
            stage_sdk(staging, wheel_version)
            environment = None
            expected = output_dir / f"redspark_harness_sdk-{wheel_version}-py3-none-any.whl"
        else:
            platform_tag, executable_name = PLATFORMS[args.platform]
            stage_runtime(staging, wheel_version, args.runtime_exe.resolve(), executable_name)
            environment = {"RSH_RUNTIME_PLATFORM_TAG": platform_tag}
            expected = output_dir / f"redspark_harness_runtime_bin-{wheel_version}-py3-none-{platform_tag}.whl"
        command = ["uv", "build", "--wheel", "--out-dir", str(output_dir), str(staging)]
        subprocess.run(command, cwd=ROOT, env=None if environment is None else {**os.environ, **environment}, check=True)
    if not expected.is_file():
        raise RuntimeError(f"build did not produce expected wheel: {expected}")
    verify_wheel(expected, args.package, wheel_version, None if args.platform is None else PLATFORMS[args.platform])
    print(expected)


def repository_version(root: Path = ROOT) -> str:
    package_json = root / "package.json"
    try:
        payload = json.loads(package_json.read_text())
    except (OSError, json.JSONDecodeError) as error:
        raise ValueError(f"could not read repository version from {package_json}") from error
    version = payload.get("version") if isinstance(payload, dict) else None
    if not isinstance(version, str) or re.fullmatch(r"\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?", version) is None:
        raise ValueError(
            f"{package_json} version must be X.Y.Z with an optional prerelease segment, got {version!r}"
        )
    return version


def pep440_version(version: str) -> str:
    """The Python spelling of a repository version.

    A release candidate is `0.0.1-rc.1` in the repository and `0.0.1rc1` under
    PEP 440. Build backends normalize to the latter, so the wheel filename and
    metadata carry it: comparing them against the repository spelling would
    reject every prerelease build.
    """
    stable, separator, prerelease = version.partition("-")
    if not separator:
        return stable
    match = re.fullmatch(r"(a|b|c|rc|alpha|beta|pre|preview)\.?(\d+)", prerelease)
    if match is None:
        raise ValueError(
            f"prerelease segment {prerelease!r} has no PEP 440 spelling; use rc.N, alpha.N, or beta.N"
        )
    identifier = {"alpha": "a", "beta": "b", "c": "rc", "pre": "rc", "preview": "rc"}.get(
        match.group(1), match.group(1)
    )
    return f"{stable}{identifier}{match.group(2)}"


def validate_release_tag(tag: str | None, version: str) -> None:
    if tag is None:
        return
    expected = f"python-v{version}"
    if tag != expected:
        raise ValueError(
            f"release tag must match repository version: expected {expected!r}, got {tag!r}"
        )


def copy_package(source: Path, destination: Path) -> None:
    shutil.copytree(
        source,
        destination,
        ignore=shutil.ignore_patterns(
            ".venv",
            ".pytest_cache",
            "__pycache__",
            "*.pyc",
            "dist",
            "node_modules",
            "redspark-harness-sdk-runtime-*",
        ),
    )


def rewrite_version(pyproject: Path, version: str) -> None:
    text, count = re.subn(
        r'^version = "[^"]+"$',
        f'version = "{version}"',
        pyproject.read_text(),
        count=1,
        flags=re.MULTILINE,
    )
    if count != 1:
        raise RuntimeError(f"could not rewrite version in {pyproject}")
    pyproject.write_text(text)


SDK_PROJECT = Path("rsh/Programs/SDK/python/sdk")
RUNTIME_PROJECT = SDK_PROJECT.with_name("sdk-runtime")
CODEX_LEGAL_DIRECTORY = Path("rsh/Engine/core/native-headless/rust-turn-control")
RUNTIME_LICENSE_EXPRESSION = "LicenseRef-RedSpark-Harness-Runtime"
RUNTIME_LICENSE_SOURCES = {
    "LICENSE": RUNTIME_PROJECT / "LICENSE",
    "LICENSE-PYTHON-MIT.txt": SDK_PROJECT / "LICENSE",
    "LICENSE-CLI-MIT.txt": Path("rsh/Programs/CLI/LICENSE"),
    "LICENSE-UPSTREAM-MIT.txt": Path("LICENSE-UPSTREAM-MIT.txt"),
    "LICENSE-REDSPARK-RESEARCH.txt": Path("LICENSE-REDSPARK-RESEARCH.txt"),
    "LICENSE-MITNC-TEMPLATE.txt": Path("LICENSE-MITNC-TEMPLATE.txt"),
    "THIRD_PARTY_NOTICES.md": Path("THIRD_PARTY_NOTICES.md"),
    "third-party/codex/LICENSE": CODEX_LEGAL_DIRECTORY / "LICENSE",
    "third-party/codex/NOTICE": CODEX_LEGAL_DIRECTORY / "NOTICE",
}


def stage_runtime_licenses(destination: Path, root: Path = ROOT) -> None:
    """Stage and declare the runtime wheel's package and component license files."""
    for name, relative_source in RUNTIME_LICENSE_SOURCES.items():
        source = root / relative_source
        if not source.is_file():
            raise RuntimeError(f"runtime release is missing license file: {source}")
        target = destination / name
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source, target)

    pyproject = destination / "pyproject.toml"
    text, count = re.subn(
        rf'^license = "{RUNTIME_LICENSE_EXPRESSION}"$',
        lambda match: f"{match[0]}\nlicense-files = {json.dumps(list(RUNTIME_LICENSE_SOURCES))}",
        pyproject.read_text(),
        count=1,
        flags=re.MULTILINE,
    )
    if count != 1:
        raise RuntimeError(f"could not declare license files in {pyproject}")
    pyproject.write_text(text)


def stage_sdk(destination: Path, version: str) -> None:
    copy_package(ROOT / SDK_PROJECT, destination)
    pyproject = destination / "pyproject.toml"
    rewrite_version(pyproject, version)
    text, count = re.subn(
        r'"redspark-harness-runtime-bin==[^"]+"',
        f'"redspark-harness-runtime-bin=={version}"',
        pyproject.read_text(),
        count=1,
    )
    if count != 1:
        raise RuntimeError("SDK must contain exactly one runtime dependency pin")
    pyproject.write_text(text)


def stage_runtime(destination: Path, version: str, executable: Path, executable_name: str) -> None:
    if executable.name != executable_name:
        raise ValueError(
            f"runtime executable must be named {executable_name}, got {executable.name}"
        )
    copy_package(ROOT / RUNTIME_PROJECT, destination)
    stage_runtime_licenses(destination)
    rewrite_version(destination / "pyproject.toml", version)
    module_dir = destination / "src" / RUNTIME_MODULE
    (module_dir / RUNTIME_METADATA_FILENAME).write_text(
        json.dumps({"name": RUNTIME_DISTRIBUTION, "version": version}) + "\n",
        encoding="utf-8",
    )
    runtime_dir = module_dir / "runtime"
    runtime_dir.mkdir(parents=True, exist_ok=True)
    source_directory = executable.parent
    for filename in runtime_filenames(executable_name):
        shutil.copy2(source_directory / filename, runtime_dir / filename)


def verify_wheel_licenses(archive: zipfile.ZipFile, metadata_path: str, package: str) -> None:
    """Verify the wheel's license expression, declared files, and exact packaged text."""
    expression = "MIT" if package == "sdk" else RUNTIME_LICENSE_EXPRESSION
    sources = {"LICENSE": SDK_PROJECT / "LICENSE"} if package == "sdk" else RUNTIME_LICENSE_SOURCES
    metadata = email.message_from_bytes(archive.read(metadata_path))
    if metadata.get("License-Expression") != expression:
        raise RuntimeError(
            f"{archive.filename} has license expression {metadata.get('License-Expression')}, expected {expression}"
        )
    files = metadata.get_all("License-File") or []
    if sorted(files) != sorted(sources):
        raise RuntimeError(f"{archive.filename} has license files {files}, expected {list(sources)}")

    license_prefix = metadata_path.removesuffix("METADATA") + "licenses/"
    for name, source in sources.items():
        archive_path = license_prefix + name
        if archive_path not in archive.namelist():
            raise RuntimeError(f"{archive.filename} is missing license file: {name}")
        if archive.read(archive_path) != (ROOT / source).read_bytes():
            raise RuntimeError(f"{archive.filename} license file does not match {source}: {name}")


def verify_wheel(
    wheel: Path,
    package: str,
    version: str,
    platform: tuple[str, str] | None,
) -> None:
    expected_tag = "py3-none-any" if platform is None else f"py3-none-{platform[0]}"
    with zipfile.ZipFile(wheel) as archive:
        wheel_metadata_path = next(name for name in archive.namelist() if name.endswith(".dist-info/WHEEL"))
        metadata_path = next(name for name in archive.namelist() if name.endswith(".dist-info/METADATA"))
        wheel_metadata = email.message_from_bytes(archive.read(wheel_metadata_path))
        metadata = email.message_from_bytes(archive.read(metadata_path))
        if wheel_metadata.get_all("Tag") != [expected_tag]:
            raise RuntimeError(f"{wheel} has wrong WHEEL tags: {wheel_metadata.get_all('Tag')}")
        if metadata.get("Version") != version:
            raise RuntimeError(f"{wheel} has version {metadata.get('Version')}, expected {version}")
        expected_distribution = SDK_DISTRIBUTION if package == "sdk" else RUNTIME_DISTRIBUTION
        if metadata.get("Name") != expected_distribution:
            raise RuntimeError(
                f"{wheel} has distribution name {metadata.get('Name')}, expected {expected_distribution}"
            )
        verify_wheel_licenses(archive, metadata_path, package)
        runtime_files = [
            name for name in archive.namelist() if "/runtime/redspark-harness-sdk-runtime-" in name
        ]
        if package == "runtime":
            assert platform is not None
            runtime_metadata_path = f"{RUNTIME_MODULE}/{RUNTIME_METADATA_FILENAME}"
            if runtime_metadata_path not in archive.namelist():
                raise RuntimeError(f"{wheel} is missing {runtime_metadata_path}")
            runtime_metadata = json.loads(archive.read(runtime_metadata_path))
            if runtime_metadata != {"name": RUNTIME_DISTRIBUTION, "version": version}:
                raise RuntimeError(f"{wheel} has invalid runtime metadata: {runtime_metadata}")
            expected_files = sorted(runtime_filenames(platform[1]))
            found_files = sorted(Path(name).name for name in runtime_files)
            if found_files != expected_files:
                raise RuntimeError(f"{wheel} runtime payload must be {expected_files}, found {found_files}")
            for runtime_file in runtime_files:
                mode = archive.getinfo(runtime_file).external_attr >> 16
                if platform[0] != "win_amd64" and mode & stat.S_IXUSR == 0:
                    raise RuntimeError(f"{wheel} runtime executable lost its executable bit: {runtime_file}")
        elif runtime_files:
            raise RuntimeError(f"SDK wheel unexpectedly contains runtime executables: {runtime_files}")
        if package == "sdk":
            requirements = metadata.get_all("Requires-Dist") or []
            expected_requirement = f"{RUNTIME_DISTRIBUTION}=={version}"
            if expected_requirement not in requirements:
                raise RuntimeError(f"{wheel} does not pin {expected_requirement}; found {requirements}")


if __name__ == "__main__":
    main()
