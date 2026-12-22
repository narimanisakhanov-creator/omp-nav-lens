"""Prepare GitHub assets. Only a clean, explicitly confirmed commit may leave the scratch directory."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tarfile
from tempfile import TemporaryDirectory
import zipfile

ROOT = Path(__file__).resolve().parents[1]
NAME = 'omp-nav-lens'
OWNER = 'narimanisakhanov-creator'
REPO = f'{OWNER}/{NAME}'
NODE = os.environ.get('npm_node_execpath', 'node')


def require(condition, message):
    if not condition:
        raise ValueError(message)


def git(*args):
    return subprocess.check_output(['git', '-C', ROOT, *args], encoding='utf-8').strip()


def runtime_files():
    docs = {'LICENSE', 'package.json', 'README.md', 'README.ru.md', 'SECURITY.md', 'CHANGELOG.md'}
    images = {'assets/banner.svg', 'assets/demo.gif', 'assets/logo.svg', 'assets/report.png'}
    modules = {f'src/{module}.js' for module in (
        'adaptive', 'controller', 'delegation', 'evidence', 'feedback', 'health', 'index', 'metrics', 'outcomes',
        'policy', 'projection', 'reading', 'revision', 'sensitivity', 'stats', 'store', 'ui', 'vocabulary',
    )}
    return docs | images | modules


def source_files():
    paths = runtime_files() | {
        '.gitignore', 'CONTRIBUTING.md', 'RELEASE.md', 'assets/social-preview.png',
        '.github/workflows/check.yml', '.github/workflows/release.yml', 'scripts/release.py',
    }
    paths.update(f'test/{name}.js' for name in ('check-installed', 'discovery', 'marketplace', 'overhead', 'rig'))
    paths.update(f'test/{name}.test.js' for name in (
        'adaptive', 'adaptive-omp', 'automatic', 'controller', 'delegation', 'health', 'install', 'lifecycle',
        'lsp-breakdown', 'omp', 'outcomes', 'paired', 'permission', 'policy', 'projection', 'reading', 'rollback',
        'stats', 'store', 'transport', 'ui',
    ))
    return paths


def build(out, manifest, sha, scratch):
    version = manifest['version']
    require(manifest['name'] == NAME and manifest['private'] is True, 'Unexpected package identity')
    require(manifest['repository']['url'] == f'git+https://github.com/{REPO}.git', 'Unexpected repository')
    require(manifest['omp']['extensions'] == ['./src/index.js'], 'Unexpected entry point')
    require(manifest['description'].strip(), 'Missing package description')
    require(not {'preinstall', 'install', 'postinstall', 'prepare'} & manifest['scripts'].keys(),
            'Install hooks must not ship')
    require(re.fullmatch(r'(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}', version), 'Expected stable version')
    require(re.fullmatch(r'[0-9a-f]{40}', sha) and int(sha, 16), 'Expected a full Git commit SHA')
    paths = source_files()
    for path in paths:
        file = ROOT / path
        require(file.is_file() and file.resolve() == file, f'Expected regular source file: {path}')
    out.mkdir()
    catalog = out / 'marketplace.json'
    plugin = {
        'name': NAME, 'description': manifest['description'], 'version': version,
        'source': {'source': 'github', 'repo': REPO, 'ref': f'v{version}', 'sha': sha},
    }
    data = {'name': NAME, 'owner': {'name': OWNER}, 'plugins': [plugin]}
    catalog.write_text(json.dumps(data, indent=2, ensure_ascii=False) + '\n', encoding='utf-8', newline='\n')
    package = out / f'{NAME}-{version}.tgz'
    npm = os.environ['npm_execpath']
    subprocess.run([NODE, npm, 'pack', '--silent', '--ignore-scripts', '--offline', '--pack-destination', out],
                   cwd=ROOT, check=True)
    expected = runtime_files()
    with tarfile.open(package, 'r:gz') as archive:
        for entry in archive:
            path = entry.name.removeprefix('package/')
            require(entry.isfile() and entry.name == f'package/{path}' and path in expected,
                    f'Unexpected or duplicate archive entry: {entry.name}')
            expected.remove(path)
            contents = archive.extractfile(entry).read()
            require(contents == (ROOT / path).read_bytes(), f'Mismatched package member: {path}')
            destination = scratch / entry.name
            destination.parent.mkdir(exist_ok=True, parents=True)
            destination.write_bytes(contents)
    require(not expected, f'Missing package entries: {expected}')
    source = out / f'{NAME}-{version}-source.zip'
    with zipfile.ZipFile(source, 'x', zipfile.ZIP_DEFLATED) as archive:
        for path in sorted(paths):
            archive.write(ROOT / path, path)
    with zipfile.ZipFile(source) as archive:
        require(archive.namelist() == sorted(paths), 'Unexpected source ZIP entries')
        for path in paths:
            require(archive.read(path) == (ROOT / path).read_bytes(), f'Mismatched source member: {path}')
    sums = ''.join(f'{hashlib.sha256(file.read_bytes()).hexdigest()}  {file.name}\n'
                   for file in (catalog, package, source))
    (out / 'SHA256SUMS').write_text(sums, encoding='ascii', newline='\n')
    print(f'{NAME} {version}: {len(runtime_files())} runtime and {len(paths)} source files verified', flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--proof', action='store_true', help='Disposable build and isolated real OMP checks')
    mode.add_argument('--build', nargs=3, metavar=('VERSION', 'SHA', 'NEW_DIRECTORY'))
    args = parser.parse_args()
    manifest = json.loads((ROOT / 'package.json').read_text(encoding='utf-8'))
    sha = git('rev-parse', 'HEAD')
    with TemporaryDirectory(prefix='nav-pack-') as name:
        scratch = Path(name)
        if args.build:
            version, expected, destination = args.build
            require(version == manifest['version'] and expected == sha, 'Version or reviewed SHA mismatch')
            require(not git('status', '--porcelain', '--untracked-files=all'), 'Expected a clean checkout')
            out = Path(destination).resolve()
            require(not out.is_relative_to(ROOT), 'Output must be outside the repository')
            tracked = set(git('ls-files').splitlines())
            require(tracked == source_files(), 'Review changes to the release source allowlist')
        else:
            out = scratch / 'artifacts'
        build(out, manifest, sha, scratch)
        if args.proof:
            # Uncommitted previews are deliberately ephemeral: their SHA is only a parser test input.
            subprocess.run([NODE, 'test/marketplace.js', '--local', sha, scratch], cwd=ROOT, check=True)
            subprocess.run([NODE, '--test', 'test/install.test.js'], cwd=ROOT, check=True,
                           env={**os.environ, 'NAV_LENS_PACKAGE': str(scratch / 'package')})


if __name__ == '__main__':
    main()
