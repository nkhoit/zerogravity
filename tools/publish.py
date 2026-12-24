"""Publish a checked static bundle; retain immutable releases for rollback."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from urllib.request import urlopen
import hashlib
import os
import re
import subprocess

from azure.core.exceptions import ResourceNotFoundError
from azure.identity import AzureCliCredential
from azure.storage.blob import ContainerClient, ContentSettings

ACCOUNT = 'https://khoitgamesprod.blob.core.windows.net'
GAME = 'zerogravity'
PREVIOUS_RELEASE = '69c76beff824b4f0c9a6cc300958014d0bd35af0'
MIGRATED_AT = '2026-12-23T15:00:24+00:00'
MIME = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
    '.woff': 'font/woff', '.woff2': 'font/woff2', '.webp': 'image/webp', '.svg': 'image/svg+xml',
    '.png': 'image/png', '.jpg': 'image/jpeg', '.json': 'application/json', '.txt': 'text/plain',
    '.webmanifest': 'application/manifest+json', '.ogg': 'audio/ogg', '.flac': 'audio/flac',
    '.mp3': 'audio/mpeg', '.glb': 'model/gltf-binary', '.part': 'application/octet-stream',
}


def publish():
    sha = os.environ['GITHUB_SHA']
    assert re.fullmatch('[a-f0-9]{40}', sha) and os.environ['GITHUB_REF'] == 'refs/heads/main'
    folder = Path('dist')
    assert (folder / 'build.txt').read_text().strip() == sha
    files = []
    for file in folder.rglob('*'):
        if file.is_symlink():
            raise ValueError(file)
        if not file.is_file() or file.name == 'staticwebapp.config.json':
            continue
        if file.suffix not in MIME or any(p.startswith('.') for p in file.relative_to(folder).parts):
            raise ValueError(file)
        files.append(file)
    blob = ContainerClient(ACCOUNT, GAME, credential=AzureCliCredential())
    root = f'{ACCOUNT}/{GAME}/'
    release = f'releases/{sha}/'
    marker = blob.get_blob_client('build.txt')
    try:
        previous = marker.get_blob_properties()
    except ResourceNotFoundError:
        previous = None
    # A hosting-only migration must not mark an unchanged game as freshly updated.
    parent = subprocess.check_output(['git', 'rev-parse', 'HEAD^'], text=True).strip()
    updated = MIGRATED_AT if parent == PREVIOUS_RELEASE else datetime.now(timezone.utc).isoformat()
    if previous and previous.metadata.get('revision') == sha:
        updated = previous.metadata['gameupdated']
    metadata = {'revision': sha, 'gameupdated': updated}

    def put(name, data, cache, meta=None):
        digest = hashlib.md5(data, usedforsecurity=False).digest()
        settings = ContentSettings(content_type=MIME[Path(name).suffix], cache_control=cache, content_md5=digest)
        target = blob.get_blob_client(name)
        target.upload_blob(data, overwrite=True, content_settings=settings, metadata=meta)
        props = target.get_blob_properties()
        assert props.size == len(data) and props.content_settings.content_md5 == digest

    def stage(file):
        name = file.relative_to(folder).as_posix()
        data = file.read_bytes()
        if file.suffix == '.webmanifest':
            # The manifest lives two levels below the stable arcade launch URL.
            import json
            manifest = json.loads(data)
            manifest.update(start_url='../../', scope='../../', id='../../')
            data = json.dumps(manifest).encode()
        put(release + name, data, 'public,max-age=31536000,immutable')

    with ThreadPoolExecutor(8) as pool:
        list(pool.map(stage, files))
    print(f'Checked {len(files)} release objects for {GAME} at {sha}', flush=True)
    page = (folder / 'index.html').read_text()
    assert '<head>' in page and '<base ' not in page
    entry = page.replace('<head>', f'<head><base href="./{release}">', 1).encode()
    current = {'index.html': entry, 'build.txt': (folder / 'build.txt').read_bytes()}
    if (folder / 'arcade.json').exists():
        current['arcade.json'] = (folder / 'arcade.json').read_bytes()
    saved = {}
    for name in current:
        try:
            stream = blob.download_blob(name)
            saved[name] = (stream.readall(), stream.properties.metadata)
        except ResourceNotFoundError:
            saved[name] = None
    try:
        put('index.html', entry, 'no-cache', metadata)
        if 'arcade.json' in current:
            put('arcade.json', current['arcade.json'], 'no-cache', metadata)
        # Startup checks this marker on pageshow. Promote both files before launching Chrome.
        put('build.txt', current['build.txt'], 'no-cache', metadata)
        subprocess.run(['xvfb-run', '-a', 'node', 'tools/check-build.mjs', sha, root + 'index.html'], check=True, timeout=240)
        for name, data in current.items():
            with urlopen(root + name, timeout=20) as response:
                assert response.read() == data
                assert response.headers['x-ms-meta-gameupdated'] == updated
    except BaseException:
        for name, old in saved.items():
            if old:
                put(name, old[0], 'no-cache', old[1])
            else:
                try:
                    blob.delete_blob(name)
                except ResourceNotFoundError:
                    pass
        raise
    print('Verified public entry point and build marker:', sha)


if __name__ == '__main__':
    publish()
