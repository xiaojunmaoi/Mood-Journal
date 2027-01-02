"""Check the actual APK includes the app and offline sound assets."""
from pathlib import Path
import json
import sys
import zipfile

sync_preview = "--sync-preview" in sys.argv[2:]

with zipfile.ZipFile(sys.argv[1]) as apk:
    required = ["AndroidManifest.xml", "classes.dex", "assets/public/index.html",
                "assets/public/app.js", "assets/public/trend.js", "assets/public/trend.css", "assets/public/assets/journal-entry.png", "assets/public/assets/icons/calendar-blank.svg", "assets/public/care.js", "assets/public/journal.js",
                "assets/public/nature-audio.js", "assets/public/care.css",
                "assets/public/album.js", "assets/public/album.css", "assets/public/journal-store.js",
                "assets/public/assets/capacitor-core.js"]
    for name in ("drinks.js", "drinks.css", "drink-store.js", "photo-codec.js", "photo-tools.js", "photo-worker.js", "assets/drink-lime.webp", "assets/drink-orange.webp", "assets/drink-tea.webp", "assets/shop-osmanthus.webp"):
        required.append("assets/public/" + name)
    for name in ("journal-basemap.js", "journal-places.js", "place-geocoder.js", "places.css",
                 "assets/icons/map-pin.svg", "assets/leaflet/leaflet.js", "assets/leaflet/leaflet.css",
                 "assets/leaflet/leaflet.markercluster.js", "assets/maplibre/maplibre-gl.js",
                 "assets/maplibre/maplibre-gl.css", "assets/maplibre/leaflet-maplibre-gl.js",
                 "assets/maps/land-110m.geojson"):
        required.append("assets/public/" + name)
    if sync_preview:
        required.extend("assets/public/" + name for name in (
            "sync-config.js", "assets/supabase-auth.js", "sync-api.js", "sync-store.js", "journal-sync.js"
        ))
    for photo in ("lake", "cafe", "sunset"):
        required.append(f"assets/public/assets/journal-demo-{photo}.webp")
    for sound in ("rain", "ocean", "forest", "stream"):
        required.extend([f"assets/public/assets/audio/{sound}.m4a", f"assets/public/assets/sound-{sound}.webp"])
    missing = [path for path in required if path not in apk.namelist()]
    if missing:
        raise SystemExit(f"Missing packaged files: {missing}")
    config = json.loads(apk.read("assets/capacitor.config.json"))
    assert config["appId"] == "com.xiaojunmaoi.xinqing"
    assert not config.get("server", {}).get("url"), "The app must load its bundled files."
    plugins = json.loads(apk.read("assets/capacitor.plugins.json"))
    for plugin in ("AppPlugin", "FilesystemPlugin", "SharePlugin", "GeolocationPlugin"):
        assert any(plugin in item["classpath"] for item in plugins), f"Missing native plugin: {plugin}"
    assert apk.testzip() is None, "Corrupt APK archive"
    source = Path('dist')
    if source.exists():
        for file in source.rglob('*'):
            if file.is_file():
                name = file.relative_to(source).as_posix()
                actual, expected = apk.read('assets/public/' + name), file.read_bytes()
                if file.suffix in {'.html', '.js', '.css', '.svg', '.json', '.geojson', '.txt', '.md'}:
                    actual, expected = actual.replace(b'\r\n', b'\n'), expected.replace(b'\r\n', b'\n')
                assert actual == expected, 'Bundled UI mismatch: ' + name
    info_path = Path(sys.argv[1]).with_name("package-info.txt")
    if sync_preview:
        sync_config = apk.read("assets/public/sync-config.js").decode("utf-8")
        assert '"url":"https://' in sync_config and '"key":"sb_publishable_' in sync_config, "Missing hosted sync configuration"
        dex_files = (name for name in apk.namelist() if name.startswith("classes") and name.endswith(".dex"))
        assert any(b"JournalSessionPlugin" in apk.read(name) for name in dex_files), "Missing encrypted Android session storage"
    if info_path.exists():
        info = info_path.read_text(encoding="utf-8")
        package = "com.xiaojunmaoi.xinqing.sync.preview" if sync_preview else "com.xiaojunmaoi.xinqing.album.v132"
        version = "1.4.7-sync-preview" if sync_preview else "1.3.2-preview"
        assert f"name='{package}'" in info, "Unexpected package ID"
        assert f"versionName='{version}'" in info, "Unexpected version"
        if sync_preview:
            assert "versionCode='15'" in info, "Unexpected sync version code"
    print("APK verified: local UI, packaged resources and native plugins.")
