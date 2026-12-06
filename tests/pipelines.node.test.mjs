// The release pipeline's shell and Node scripts (scripts/ci/), run for real with stand-ins for the
// signing and store tools, under /bin/bash (3.2 on macOS). Also the secret rules of the release
// workflows. Run with: node --test tests/pipelines.node.test.mjs
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateRawSync } from 'node:zlib';

const repo = fileURLToPath(new URL('..', import.meta.url));
const scripts = join(repo, 'scripts', 'ci');
const macOnly = { skip: process.platform !== 'darwin' && 'needs the macOS tools plutil and PlistBuddy' };
const gpgPath = spawnSync('/bin/bash', ['-c', 'command -v gpg'], { encoding: 'utf8' }).stdout.trim();

/** A scratch world for one script run: stand-in tools first on PATH, and the runner's files. */
function world(t) {
  const dir = mkdtempSync(join(tmpdir(), 'p'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, 'bin');
  const home = join(dir, 'home');
  const runner = join(dir, 'r');
  for (const d of [bin, home, runner]) mkdirSync(d);
  const files = { GITHUB_ENV: join(dir, 'env'), GITHUB_OUTPUT: join(dir, 'output'), GITHUB_STEP_SUMMARY: join(dir, 'summary') };
  for (const f of Object.values(files)) writeFileSync(f, '');
  const log = join(dir, 'log');
  writeFileSync(log, '');

  const w = {
    dir,
    runner,
    home,
    log,
    stub(name, body, at = bin) {
      mkdirSync(at, { recursive: true });
      const path = join(at, name);
      writeFileSync(path, `#!/bin/bash\nset -eu\necho "${name} $*" >>"$STUB_LOG"\n${body}\n`);
      chmodSync(path, 0o755);
    },
    file(path, content) {
      const full = join(dir, path);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content);
      return full;
    },
    run(script, args = [], env = {}, options = {}) {
      const result = spawnSync('/bin/bash', [join(scripts, script), ...args], {
        cwd: options.cwd ?? dir,
        encoding: 'utf8',
        env: {
          PATH: [bin, dirname(process.execPath), ...(options.path ?? []), '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':'),
          HOME: home,
          RUNNER_TEMP: runner,
          STUB_LOG: log,
          ...files,
          ...env,
        },
      });
      return { status: result.status, out: `${result.stdout}${result.stderr}` };
    },
    read: (name) => readFileSync(files[name], 'utf8'),
    calls: () => readFileSync(log, 'utf8'),
    buildTools(version = '36.0.0') {
      return join(dir, 'sdk', 'build-tools', version);
    },
    get sdk() {
      return join(dir, 'sdk');
    },
  };
  // Tools that would touch this machine's keychain, signing or accounts fail unless a test stubs them.
  for (const name of ['security', 'codesign', 'xcrun', 'xcodebuild', 'spctl', 'hdiutil', 'gh', 'curl', 'java', 'jarsigner']) {
    w.stub(name, `echo "unexpected call to ${name}" >&2; exit 99`);
  }
  return w;
}

function ok(result) {
  assert.equal(result.status, 0, result.out);
}

function fails(result, pattern) {
  assert.notEqual(result.status, 0, result.out);
  if (pattern) assert.match(result.out, pattern);
}

/** A zip of `[name, data, stored]` entries, enough for unzip and the library checker. */
function zip(entries) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const [name, data, stored = true] of entries) {
    const body = stored ? data : deflateRawSync(data);
    const id = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(stored ? 0 : 8, 8);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(id.length, 26);
    locals.push(local, id, body);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50, 0);
    record.writeUInt16LE(20, 4);
    record.writeUInt16LE(20, 6);
    record.writeUInt16LE(stored ? 0 : 8, 10);
    record.writeUInt32LE(crc32(data), 16);
    record.writeUInt32LE(body.length, 20);
    record.writeUInt32LE(data.length, 24);
    record.writeUInt16LE(id.length, 28);
    record.writeUInt32LE(offset, 42);
    central.push(record, id);
    offset += 30 + id.length + body.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

/** A 64-bit ELF with one PT_LOAD segment of the given alignment. */
function elf(align) {
  const image = Buffer.alloc(64 + 56);
  image.writeUInt32BE(0x7f454c46, 0);
  image[4] = 2;
  image[5] = 1;
  image.writeBigUInt64LE(64n, 32);
  image.writeUInt16LE(56, 54);
  image.writeUInt16LE(1, 56);
  image.writeUInt32LE(1, 64);
  image.writeBigUInt64LE(BigInt(align), 64 + 48);
  return image;
}

function plist(values) {
  const render = (value) =>
    typeof value === 'object'
      ? `<dict>${Object.entries(value).map(([k, v]) => `<key>${k}</key>${render(v)}`).join('')}</dict>`
      : `<string>${value}</string>`;
  return `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">${render(values)}</plist>\n`;
}

function appBundle(w, root, info = {}) {
  const values = {
    CFBundleIdentifier: 'com.example.planning',
    CFBundleExecutable: 'App',
    CFBundleShortVersionString: '4.3.0',
    CFBundleVersion: '7',
    MinimumOSVersion: '16.4',
    UILaunchStoryboardName: 'LaunchScreen',
    UIApplicationSceneManifest: { UIApplicationSupportsMultipleScenes: 'false' },
    DTSDKName: 'iphoneos26.2',
    ...info,
  };
  for (const key of Object.keys(values)) if (values[key] === undefined) delete values[key];
  w.file(join(root, 'Info.plist'), plist(values));
  w.file(join(root, 'public', 'index.html'), '<!doctype html>');
  w.file(join(root, 'PrivacyInfo.xcprivacy'), plist({ NSPrivacyTracking: 'false' }));
  return join(w.dir, root);
}

describe('require-secrets.sh', () => {
  it('names the missing secrets and does not report the lane complete', (t) => {
    const w = world(t);
    const result = w.run('require-secrets.sh', ['Android signing', 'A', 'B'], { HAVE_A: 'true', HAVE_B: 'false' });
    fails(result, /these secrets are not set: B/);
    assert.doesNotMatch(w.read('GITHUB_OUTPUT'), /complete=true/);
    assert.match(w.read('GITHUB_STEP_SUMMARY'), /Android signing was not run/);
  });

  it('reports complete when every secret is set', (t) => {
    const w = world(t);
    ok(w.run('require-secrets.sh', ['Lane', 'A', 'B'], { HAVE_A: 'true', HAVE_B: 'true' }));
    assert.match(w.read('GITHUB_OUTPUT'), /^complete=true$/m);
  });
});

describe('mobile-release-plan.sh', () => {
  const inputs = { PLATFORM: 'both', VERSION_NAME: '4.3.0', BUILD_NUMBER: '7', SIGN: 'false', UPLOAD_TESTFLIGHT: 'false', GITHUB_SHA: 'abc' };

  it('plans a dry run without asking GitHub for anything', (t) => {
    const w = world(t);
    ok(w.run('mobile-release-plan.sh', [], inputs));
    assert.equal(w.read('GITHUB_OUTPUT'), 'version=4.3.0\nnumber=7\nandroid=true\nios=true\nsign=false\ntestflight=false\n');
    assert.doesNotMatch(w.calls(), /^gh /m);
    assert.match(w.read('GITHUB_STEP_SUMMARY'), /Mode: dry run: unsigned artifacts only/);
  });

  it('signs only after a successful mobile build of the commit', (t) => {
    const w = world(t);
    w.stub('gh', 'echo "${GREEN_RUNS}"');
    fails(w.run('mobile-release-plan.sh', [], { ...inputs, SIGN: 'true', GREEN_RUNS: '0' }), /mobile-build\.yml successfully/);
    ok(w.run('mobile-release-plan.sh', [], { ...inputs, SIGN: 'true', PLATFORM: 'ios', UPLOAD_TESTFLIGHT: 'true', GREEN_RUNS: '1' }));
    assert.match(w.calls(), /^gh run list --workflow mobile-build\.yml --commit abc --status success/m);
    assert.match(w.read('GITHUB_OUTPUT'), /^testflight=true$/m);
    // The plan job runs before any signing job: it says what was asked for, never that it was done.
    assert.match(w.read('GITHUB_STEP_SUMMARY'), /Mode: signing requested; the signing jobs report what was signed\./);
    assert.doesNotMatch(w.read('GITHUB_STEP_SUMMARY'), /signed with/);
  });

  for (const [name, change] of [
    ['a version with a leading zero', { VERSION_NAME: '4.03.0' }],
    ['a two-part version', { VERSION_NAME: '4.3' }],
    ['a version with a suffix', { VERSION_NAME: '4.3.0-rc1' }],
    ['build number 0', { BUILD_NUMBER: '0' }],
    ['a build number past the versionCode range', { BUILD_NUMBER: '2100000001' }],
    ['a build number that is not a number', { BUILD_NUMBER: '7;ls' }],
    ['an upload without signing', { UPLOAD_TESTFLIGHT: 'true' }],
    ['a TestFlight upload of Android alone', { PLATFORM: 'android', SIGN: 'true', UPLOAD_TESTFLIGHT: 'true' }],
    ['an unknown platform', { PLATFORM: 'web' }],
  ]) {
    it(`refuses ${name}`, (t) => {
      const w = world(t);
      w.stub('gh', 'echo 1');
      fails(w.run('mobile-release-plan.sh', [], { ...inputs, ...change }));
      assert.equal(w.read('GITHUB_OUTPUT'), '');
    });
  }
});

describe('desktop-plan.sh', () => {
  const output = (w) => Object.fromEntries(w.read('GITHUB_OUTPUT').trim().split('\n').map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));

  it('builds all three platforms by default, with the attempt in the artifact suffix', (t) => {
    const w = world(t);
    ok(w.run('desktop-plan.sh', [], { RUN_ATTEMPT: '2' }));
    const plan = output(w);
    assert.deepEqual(JSON.parse(plan.matrix).include.map((m) => [m.platform, m.os]), [
      ['macOS', 'macos-26'],
      ['Windows', 'windows-latest'],
      ['Linux', 'ubuntu-24.04'],
    ]);
    assert.equal(plan.linux, 'true');
    assert.equal(plan.suffix, 'attempt2');
  });

  it('builds one platform when asked, and skips the Linux smoke test without Linux', (t) => {
    const w = world(t);
    ok(w.run('desktop-plan.sh', [], { PLATFORMS: 'windows', LINUX_RUNNER: 'ubuntu-22.04' }));
    assert.equal(JSON.parse(output(w).matrix).include.length, 1);
    assert.equal(output(w).linux, 'false');
  });

  it('refuses a platform or runner it does not know', (t) => {
    const w = world(t);
    fails(w.run('desktop-plan.sh', [], { PLATFORMS: 'ios' }));
    fails(w.run('desktop-plan.sh', [], { LINUX_RUNNER: 'self-hosted' }));
  });
});

describe('Android 16 KB check', () => {
  const check = (file) => spawnSync(process.execPath, [join(scripts, 'check-android-16kb.mjs'), file], { encoding: 'utf8' });

  it('passes aligned 64-bit libraries, stored or compressed, and ignores 32-bit ones', (t) => {
    const w = world(t);
    const apk = w.file('a.apk', zip([
      ['lib/arm64-v8a/libone.so', elf(0x4000)],
      ['lib/x86_64/libtwo.so', elf(0x10000), false],
      ['lib/armeabi-v7a/libold.so', Buffer.from('not checked')],
      ['assets/public/index.html', Buffer.from('x')],
    ]));
    const result = check(apk);
    assert.equal(result.status, 0, result.stdout);
    assert.match(result.stdout, /native-libraries=2\n$/);
  });

  it('fails a 4 KB aligned library in a bundle', (t) => {
    const w = world(t);
    const result = check(w.file('a.aab', zip([['base/lib/arm64-v8a/libold.so', elf(0x1000), false]])));
    assert.equal(result.status, 1);
    assert.match(result.stdout, /LOAD alignment 0x1000, below 0x4000/);
  });

  it('fails a library it cannot read and a file that is no zip', (t) => {
    const w = world(t);
    assert.equal(check(w.file('b.apk', zip([['lib/arm64-v8a/libx.so', Buffer.alloc(80)]]))).status, 1);
    assert.equal(check(w.file('c.apk', Buffer.from('nothing'))).status, 1);
  });

  function sdk(w, zipalign = 'exit 0') {
    w.stub('zipalign', zipalign, w.buildTools());
    return { ANDROID_HOME: w.sdk };
  }

  it('runs zipalign -c -P 16 -v 4 on an APK and fails with it', (t) => {
    const w = world(t);
    const apk = w.file('a.apk', zip([['lib/arm64-v8a/libone.so', elf(0x4000)]]));
    ok(w.run('check-android-16kb.sh', [apk], sdk(w)));
    assert.match(w.calls(), new RegExp(`^zipalign -c -P 16 -v 4 ${apk}$`, 'm'));
    fails(w.run('check-android-16kb.sh', [apk], sdk(w, 'echo "Verification FAILED"; exit 1')), /zipalign -c -P 16 -v 4 failed/);
  });

  it('asks bundletool for the page alignment only when a bundle has native libraries', (t) => {
    const w = world(t);
    const plain = w.file('plain.aab', zip([['base/assets/public/index.html', Buffer.from('x')]]));
    ok(w.run('check-android-16kb.sh', [plain], sdk(w)));
    assert.doesNotMatch(w.calls(), /^(curl|java) /m);

    w.stub('curl', 'while [ "$1" != "-o" ]; do shift; done; echo jar >"$2"');
    w.stub('sha256sum', 'cat >/dev/null');
    w.stub('java', 'echo "{\\"alignment\\": \\"${ALIGNMENT}\\"}"');
    const native = w.file('native.aab', zip([['base/lib/arm64-v8a/libone.so', elf(0x4000)]]));
    ok(w.run('check-android-16kb.sh', [native], { ...sdk(w), ALIGNMENT: 'PAGE_ALIGNMENT_16K' }));
    assert.match(w.calls(), /^java -jar .*bundletool\.jar dump config --bundle=.*native\.aab$/m);
    assert.match(w.calls(), /^curl .*bundletool-all-1\.18\.3\.jar/m);
    fails(w.run('check-android-16kb.sh', [native], { ...sdk(w), ALIGNMENT: 'PAGE_ALIGNMENT_4K' }), /PAGE_ALIGNMENT_16K/);
  });

  it('refuses build-tools too old to check 16 KB alignment', (t) => {
    const w = world(t);
    w.stub('zipalign', 'exit 0', w.buildTools('34.0.0'));
    const apk = w.file('a.apk', zip([['x', Buffer.from('x')]]));
    fails(w.run('check-android-16kb.sh', [apk], { ANDROID_HOME: w.sdk }), /build-tools 35 or newer/);
  });
});

describe('verify-android-release.sh', () => {
  function release(t, { badging = "package: name='x' versionCode='7' versionName='4.3.0' platformBuildVersionName='16' platformBuildVersionCode='36'\\ntargetSdkVersion:'36'", index = true } = {}) {
    const w = world(t);
    w.stub('aapt2', `printf "${badging}\\n"`, w.buildTools());
    // The pinned bundletool: curl fetches the jar, and `java -jar` answers `dump manifest --xpath`
    // for the app bundle from the AAB_* values, which a test can change.
    w.stub('curl', 'while [ "$1" != "-o" ]; do shift; done; echo jar >"$2"');
    w.stub('sha256sum', 'cat >/dev/null');
    w.stub('java', [
      '[ -z "${AAB_UNREADABLE:-}" ] || { echo "bundletool: could not read the bundle" >&2; exit 1; }',
      'xpath=""',
      'for arg in "$@"; do case "$arg" in --xpath=*) xpath="${arg#--xpath=}";; esac; done',
      'case "$xpath" in',
      '  /manifest/uses-sdk/@android:targetSdkVersion) echo "$AAB_TARGET";;',
      '  /manifest/@android:versionName) echo "$AAB_NAME";;',
      '  /manifest/@android:versionCode) echo "$AAB_CODE";;',
      '  *) echo "unexpected xpath $xpath" >&2; exit 2;;',
      'esac',
    ].join('\n'));
    const apk = w.file('a.apk', zip(index ? [['assets/public/index.html', Buffer.from('x')]] : [['classes.dex', Buffer.from('x')]]));
    const aab = w.file('a.aab', zip([['base/assets/public/index.html', Buffer.from('x')]]));
    const bundle = { AAB_TARGET: '36', AAB_NAME: '4.3.0', AAB_CODE: '7' };
    return { w, run: (env = {}) => w.run('verify-android-release.sh', [apk, aab], { ANDROID_HOME: w.sdk, ...bundle, ...env }) };
  }

  it('passes a release with the web bundle, API 36 and the asked-for version', (t) => {
    const { w, run } = release(t);
    ok(run({ EXPECTED_VERSION_NAME: '4.3.0', EXPECTED_VERSION_CODE: '7' }));
    // The app bundle is read from its own manifest, with the pinned bundletool.
    assert.match(w.calls(), /^curl .*bundletool-all-1\.18\.3\.jar/m);
    assert.match(w.calls(), /^java -jar .*bundletool\.jar dump manifest --bundle=.*a\.aab --xpath=\/manifest\/uses-sdk\/@android:targetSdkVersion$/m);
    assert.match(w.calls(), /^java -jar .*bundletool\.jar dump manifest --bundle=.*a\.aab --xpath=\/manifest\/@android:versionCode$/m);
  });

  it('refuses a missing web bundle, an old target API or another version', (t) => {
    fails(release(t, { index: false }).run(), /web bundle was not synced/);
    fails(release(t, { badging: "package: name='x' versionCode='7' versionName='4.3.0'\\ntargetSdkVersion:'35'" }).run(), /target API 36/);
    fails(release(t).run({ EXPECTED_VERSION_CODE: '8' }), /version code 7, not 8/);
    fails(release(t).run({ EXPECTED_VERSION_NAME: '4.4.0' }), /version 4\.3\.0, not 4\.4\.0/);
  });

  it('refuses an app bundle with an older target API or another version than the APK', (t) => {
    fails(release(t).run({ AAB_TARGET: '35' }), /target API 36 or newer; the app bundle targets 35/);
    fails(release(t).run({ AAB_CODE: '6', EXPECTED_VERSION_CODE: '7' }), /The app bundle has version code 6, not 7/);
    fails(release(t).run({ AAB_NAME: '4.2.0', EXPECTED_VERSION_NAME: '4.3.0' }), /The app bundle is version 4\.2\.0, not 4\.3\.0/);
    // Without an asked-for version, the two files must still agree.
    fails(release(t).run({ AAB_CODE: '6' }), /The APK is version 4\.3\.0 \(7\) but the app bundle is version 4\.3\.0 \(6\)/);
    fails(release(t).run({ AAB_NAME: '4.2.0' }), /app bundle is version 4\.2\.0 \(7\)/);
  });

  it('refuses an app bundle whose manifest cannot be read', (t) => {
    fails(release(t).run({ AAB_UNREADABLE: '1' }), /bundletool could not read \/manifest\/uses-sdk\/@android:targetSdkVersion/);
    fails(release(t).run({ AAB_TARGET: '' }), /the app bundle targets nothing readable/);
    fails(release(t).run({ AAB_TARGET: 'none' }), /the app bundle targets none/);
  });
});

describe('android-sign.sh', () => {
  const secrets = { KEYSTORE_B64: Buffer.from('keystore-bytes').toString('base64'), STORE_PASSWORD: 'store-secret', KEY_ALIAS: 'upload-alias', KEY_PASSWORD: 'key-secret' };

  function signing(t, verdict = 'jar verified.') {
    const w = world(t);
    // zipalign must never see the secrets; the signers read the passwords from the environment.
    w.stub('zipalign', 'env | grep -E "^(KEYSTORE_B64|STORE_PASSWORD|KEY_PASSWORD|KS_PASS|KEY_PASS)=" && exit 3; while [ $# -gt 2 ]; do shift; done; cp "$1" "$2"', w.buildTools());
    w.stub('apksigner', [
      'if [ "$1" = verify ]; then echo "Verified using v2 scheme (APK Signature Scheme v2): true"; exit 0; fi',
      '[ "$KS_PASS" = store-secret ]',
      '[ "$KEY_PASS" = key-secret ]',
      'while [ $# -gt 0 ]; do case "$1" in --ks) [ "$(cat "$2")" = keystore-bytes ];; --out) out="$2";; esac; last="$1"; shift; done',
      'cp "$last" "$out"',
    ].join('\n'), w.buildTools());
    w.stub('jarsigner', [
      `if [ "$1" = -verify ]; then echo "${verdict}"; exit 0; fi`,
      'while [ $# -gt 0 ]; do case "$1" in -signedjar) out="$2"; input="$3";; esac; shift; done',
      'cp "$input" "$out"',
    ].join('\n'));
    w.stub('sha256sum', 'for f in "$@"; do echo "0  $f"; done');
    const apk = w.file('u.apk', 'apk');
    const aab = w.file('u.aab', 'aab');
    const out = join(w.dir, 'out');
    return { w, out, run: () => w.run('android-sign.sh', [apk, aab, out, 'planning-4.3.0-7'], { ANDROID_HOME: w.sdk, ...secrets }) };
  }

  it('aligns, signs and verifies both files without handing secrets to other tools', (t) => {
    const { w, out, run } = signing(t);
    const result = run();
    ok(result);
    assert.deepEqual(readdirSync(out).sort(), ['SHA256SUMS', 'planning-4.3.0-7-signed.aab', 'planning-4.3.0-7-signed.apk']);
    for (const secret of ['store-secret', 'key-secret', secrets.KEYSTORE_B64]) assert.ok(!result.out.includes(secret), secret);
    assert.match(w.calls(), /^zipalign -P 16 -f 4 /m);
    assert.match(w.calls(), /^jarsigner .*-storepass:env KS_PASS -keypass:env KEY_PASS/m);
    assert.deepEqual(readdirSync(w.runner), [], 'the keystore is deleted');
  });

  it('refuses a bundle that jarsigner calls unsigned, although it exits 0', (t) => {
    fails(signing(t, 'jar is unsigned.').run(), /does not verify/);
  });

  it('refuses to run with an empty secret', (t) => {
    const w = world(t);
    const apk = w.file('u.apk', 'apk');
    fails(w.run('android-sign.sh', [apk, apk, join(w.dir, 'o'), 'x'], { ...secrets, KEY_PASSWORD: '' }), /KEY_PASSWORD is empty/);
  });
});

describe('select-xcode.sh', () => {
  function xcode(t, sdk = '26.2') {
    const w = world(t);
    w.stub('xcodebuild', 'echo "Xcode 26.2"; echo "Build version 17C52"');
    w.stub('xcrun', `echo "${sdk}"`);
    return w;
  }

  it('selects a named Xcode and writes DEVELOPER_DIR', (t) => {
    const w = xcode(t);
    mkdirSync(join(w.dir, 'apps', 'Xcode_26.2.app', 'Contents', 'Developer'), { recursive: true });
    ok(w.run('select-xcode.sh', [], { XCODE_VERSION: '26.2', XCODE_APPS_DIR: join(w.dir, 'apps') }));
    assert.match(w.read('GITHUB_ENV'), /^DEVELOPER_DIR=.*Xcode_26\.2\.app\/Contents\/Developer$/m);
    // Selecting an Xcode is not a build: nothing has been archived when the summary is written.
    assert.match(w.read('GITHUB_STEP_SUMMARY'), /^Selected Xcode 26\.2, iOS SDK 26\.2\.$/m);
    assert.doesNotMatch(w.read('GITHUB_STEP_SUMMARY'), /Built with/);
  });

  it('refuses a missing Xcode, a malformed version or an SDK older than 26', (t) => {
    const w = xcode(t);
    fails(w.run('select-xcode.sh', [], { XCODE_VERSION: '99.0', XCODE_APPS_DIR: join(w.dir, 'apps') }), /not installed/);
    fails(w.run('select-xcode.sh', [], { XCODE_VERSION: '26.2/../..' }), /must look like/);
    fails(xcode(t, '18.5').run('select-xcode.sh'), /iOS 26 SDK or newer/);
  });
});

describe('verify-ios-app.sh', macOnly, () => {
  it('passes a built app that meets the upload rules', (t) => {
    const w = world(t);
    ok(w.run('verify-ios-app.sh', [appBundle(w, 'App.app'), '4.3.0', '7']));
  });

  for (const [name, change, pattern] of [
    ['another build number', { CFBundleVersion: '6' }, /build 6, not 7/],
    ['a minimum below iOS 15', { MinimumOSVersion: '14.0' }, /15 or newer/],
    ['no launch screen', { UILaunchStoryboardName: undefined }, /no launch screen/],
    ['no scene manifest', { UIApplicationSceneManifest: undefined }, /no scene manifest/],
    ['an old SDK', { DTSDKName: 'iphoneos18.5' }, /iOS 26 SDK/],
  ]) {
    it(`refuses ${name}`, (t) => {
      const w = world(t);
      fails(w.run('verify-ios-app.sh', [appBundle(w, 'App.app', change), '4.3.0', '7']), pattern);
    });
  }
});

describe('iOS signing scripts', macOnly, () => {
  const fingerprint = 'A'.repeat(40);

  it('installs the certificate and profile, masking names before anything else prints', (t) => {
    const w = world(t);
    w.stub('security', [
      'case "$1" in',
      '  cms) cat "$STUB_PROFILE" ;;',
      `  find-identity) echo '  1) ${fingerprint} "Apple Distribution: Example Holder (ABCDE12345)"' ;;`,
      'esac',
    ].join('\n'));
    const profile = w.file('profile.plist', plist({ Name: 'Planning Store', TeamName: 'Example Team', UUID: '1111-2222' }));
    const result = w.run('ios-import-signing.sh', [], {
      CERT_B64: Buffer.from('p12').toString('base64'),
      CERT_PASSWORD: 'cert-secret',
      PROFILE_B64: Buffer.from('profile').toString('base64'),
      STUB_PROFILE: profile,
    });
    ok(result);
    for (const name of ['Planning Store', 'Example Team', 'Apple Distribution: Example Holder (ABCDE12345)', 'Example Holder', 'ABCDE12345']) {
      assert.ok(result.out.includes(`::add-mask::${name}\n`), name);
    }
    assert.ok(!result.out.includes('cert-secret'));
    assert.match(w.read('GITHUB_ENV'), /^PROFILE_UUID=1111-2222$/m);
    assert.ok(existsSync(join(w.home, 'Library', 'Developer', 'Xcode', 'UserData', 'Provisioning Profiles', 'planning.mobileprovision')));
    assert.deepEqual(readdirSync(w.runner), [], 'key material is deleted');
  });

  it('archives, checks the app and exports one .ipa with only the app target given a profile', (t) => {
    const w = world(t);
    const built = appBundle(w, 'built/App.app');
    w.stub('xcodebuild', [
      'args="$*"',
      'while [ $# -gt 0 ]; do case "$1" in -archivePath) archive="$2";; -exportPath) out="$2";; -exportOptionsPlist) cp "$2" "$RUNNER_TEMP/seen-options";; esac; shift; done',
      'case "$args" in',
      '  *-exportArchive*) mkdir -p "$out"; echo ipa >"$out/App.ipa" ;;',
      `  *) mkdir -p "$archive/Products/Applications"; cp -R "${built}" "$archive/Products/Applications/App.app" ;;`,
      'esac',
    ].join('\n'));
    ok(w.run('ios-archive-export.sh', [], { TEAM_ID: 'ABCDE12345', PROFILE_UUID: '1111-2222', VERSION_NAME: '4.3.0', BUILD_NUMBER: '7' }));
    assert.equal(readFileSync(join(w.runner, 'signing.xcconfig'), 'utf8'), 'PROFILE_App = 1111-2222\nPROVISIONING_PROFILE_SPECIFIER = $(PROFILE_$(TARGET_NAME))\n');
    assert.match(readFileSync(join(w.runner, 'seen-options'), 'utf8'), /<key>destination<\/key><string>export<\/string>/);
    assert.deepEqual(readdirSync(join(w.runner, 'export')).sort(), ['SHA256SUMS', 'companion-planning-4.3.0-7.ipa']);
    assert.match(readFileSync(join(w.runner, 'export', 'SHA256SUMS'), 'utf8'), /companion-planning-4\.3\.0-7\.ipa/);
  });
});

describe('ios-upload-testflight.sh', () => {
  const key = '-----BEGIN PRIVATE KEY-----\nMIGTAgEA\n-----END PRIVATE KEY-----';
  for (const [form, value] of [['the .p8 text', key], ['its base64', Buffer.from(`${key}\n`).toString('base64')]]) {
    it(`uploads with an API key given as ${form}, and deletes the key file`, (t) => {
      const w = world(t);
      w.stub('xcodebuild', [
        'while [ $# -gt 0 ]; do case "$1" in -authenticationKeyPath) cp "$2" "$RUNNER_TEMP/seen-key"; echo "$2" >"$RUNNER_TEMP/key-path";; -exportOptionsPlist) cp "$2" "$RUNNER_TEMP/seen-options";; esac; shift; done',
        'env | grep -q "^APPSTORE_PRIVATE_KEY=" && exit 3',
        'exit 0',
      ].join('\n'));
      mkdirSync(join(w.runner, 'Planning.xcarchive'));
      ok(w.run('ios-upload-testflight.sh', [], { APPSTORE_KEY_ID: 'KEY123', APPSTORE_ISSUER_ID: 'issuer', APPSTORE_PRIVATE_KEY: value, TEAM_ID: 'ABCDE12345', PROFILE_UUID: '1111' }));
      assert.equal(readFileSync(join(w.runner, 'seen-key'), 'utf8').trim(), key);
      assert.match(readFileSync(join(w.runner, 'seen-options'), 'utf8'), /<key>destination<\/key><string>upload<\/string>/);
      assert.ok(!existsSync(readFileSync(join(w.runner, 'key-path'), 'utf8').trim()));
      assert.doesNotMatch(w.calls(), /altool/);
    });
  }
});

describe('macos-import-signing.sh', () => {
  const fingerprint = 'B'.repeat(40);

  function certificate(w, unit) {
    const pem = join(w.dir, 'c.pem');
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-keyout', join(w.dir, 'k.pem'), '-out', pem, '-subj', `/CN=Test Authority/OU=${unit}/O=Test`], { stdio: 'ignore' });
    return pem;
  }

  function importing(t, unit) {
    const w = world(t);
    w.stub('uuidgen', 'echo keychain-password');
    w.stub('security', [
      'case "$1" in',
      `  find-identity) echo '  1) ${fingerprint} "Developer ID Application: Example Holder (ABCDE12345)"' ;;`,
      `  find-certificate) echo "SHA-256 hash: 00"; echo "SHA-1 hash: ${fingerprint}"; cat "$STUB_PEM" ;;`,
      'esac',
    ].join('\n'));
    const result = w.run('macos-import-signing.sh', [], { APPLE_CERTIFICATE: Buffer.from('p12').toString('base64'), APPLE_CERTIFICATE_PASSWORD: 'cert-secret', STUB_PEM: certificate(w, unit) });
    ok(result);
    assert.ok(result.out.includes('::add-mask::Example Holder\n'));
    assert.ok(!result.out.includes('cert-secret'));
    assert.match(w.read('GITHUB_ENV'), new RegExp(`^SIGNING_IDENTITY=${fingerprint}$`, 'm'));
    return result.out;
  }

  it('prints a G2 issuer without a warning', (t) => {
    const out = importing(t, 'G2');
    assert.match(out, /Developer ID certificate issuer: .*OU=G2/);
    assert.doesNotMatch(out, /::warning::/);
  });

  it('warns about an issuer other than G2', (t) => {
    assert.match(importing(t, 'G1'), /::warning::This certificate was not issued by the Developer ID G2 authority/);
  });
});

describe('macOS app signing', macOnly, () => {
  it('signs nested code before the app', (t) => {
    const w = world(t);
    w.file('Planning.app/Contents/Info.plist', plist({ CFBundleExecutable: 'main' }));
    for (const path of ['MacOS/main', 'MacOS/helper']) chmodSync(w.file(`Planning.app/Contents/${path}`, 'x'), 0o755);
    w.file('Planning.app/Contents/Frameworks/lib.dylib', 'x');
    w.stub('codesign', 'exit 0');
    ok(w.run('macos-sign-app.sh', [join(w.dir, 'Planning.app')], { SIGNING_IDENTITY: 'ABC' }));
    const signed = w.calls().split('\n').filter((l) => l.startsWith('codesign --force')).map((l) => l.slice(l.indexOf('Planning.app')));
    assert.deepEqual(signed, ['Planning.app/Contents/Frameworks/lib.dylib', 'Planning.app/Contents/MacOS/helper', 'Planning.app']);
    assert.match(w.calls(), /--options runtime --timestamp --sign ABC/);
  });

  function notary(t, status) {
    const w = world(t);
    w.stub('xcrun', `case "$1 $2" in "notarytool submit") echo '{"id":"42","status":"${status}"}' ;; esac`);
    w.stub('spctl', 'exit 0');
    const dmg = w.file('Planning.dmg', 'x');
    const result = w.run('macos-notarize.sh', [dmg], { APPLE_ID: 'a@example.invalid', APPLE_PASSWORD: 'app-secret', APPLE_TEAM_ID: 'ABCDE12345' });
    return { w, result };
  }

  it('staples only after Apple accepts, and shows the log otherwise', (t) => {
    const accepted = notary(t, 'Accepted');
    ok(accepted.result);
    assert.match(accepted.w.calls(), /^xcrun stapler staple .*Planning\.dmg$/m);
    const refused = notary(t, 'Invalid');
    fails(refused.result, /status: Invalid/);
    assert.match(refused.w.calls(), /^xcrun notarytool log 42 /m);
    assert.doesNotMatch(refused.w.calls(), /stapler/);
  });
});

describe('linux-sign.sh', { skip: !gpgPath && 'needs gpg' }, () => {
  it('signs SHA256SUMS with a throwaway key and refuses changed bundles', (t) => {
    const w = world(t);
    const keyring = join(w.dir, 'k');
    mkdirSync(keyring, { mode: 0o700 });
    const gpg = (...args) => execFileSync(gpgPath, ['--homedir', keyring, '--batch', '--pinentry-mode', 'loopback', '--passphrase', 'throwaway', ...args], { stdio: ['ignore', 'pipe', 'ignore'] });
    // Stops this keyring's agent while its directory still exists.
    const stopAgent = () => spawnSync(join(dirname(gpgPath), 'gpgconf'), ['--homedir', keyring, '--kill', 'all']);
    gpg('--quick-generate-key', 'Throwaway Signer <signer@example.invalid>', 'ed25519', 'sign', 'never');
    const secret = gpg('--armor', '--export-secret-keys');
    stopAgent();
    const bundle = join(w.dir, 'bundles');
    w.file('bundles/app.AppImage', 'image');
    const sums = execFileSync('/bin/bash', ['-c', 'PATH="$PATH:/sbin" sha256sum app.AppImage'], { cwd: bundle, encoding: 'utf8' });
    w.file('bundles/SHA256SUMS', sums);
    // gpg-agent's socket paths are limited to about 100 characters, so the runner directory is short.
    const runner = mkdtempSync(join(tmpdir(), 'g'));
    t.after(() => rmSync(runner, { recursive: true, force: true }));
    const env = { LINUX_GPG_PRIVATE_KEY: secret.toString('base64'), LINUX_GPG_PASSPHRASE: 'throwaway', RUNNER_TEMP: runner };
    const path = [dirname(gpgPath)];

    const result = w.run('linux-sign.sh', [bundle], env, { path });
    ok(result);
    assert.ok(result.out.includes('::add-mask::Throwaway Signer\n'));
    assert.ok(result.out.includes('::add-mask::signer@example.invalid\n'));
    gpg('--verify', join(bundle, 'SHA256SUMS.asc'), join(bundle, 'SHA256SUMS'));
    stopAgent();
    assert.deepEqual(readdirSync(runner), [], 'the temporary keyring is deleted');

    writeFileSync(join(bundle, 'app.AppImage'), 'changed');
    fails(w.run('linux-sign.sh', [bundle], env, { path }), /does not match/);
  });
});

describe('release workflows', () => {
  const read = (name) => readFileSync(join(repo, '.github', 'workflows', name), 'utf8');
  const pipeline = ['mobile-build.yml', 'mobile-release.yml', 'desktop-build.yml', 'desktop-release.yml'];

  it('start only by hand, or from another workflow', () => {
    for (const name of pipeline) {
      const triggers = read(name).split(/^on:\n/m)[1].split(/^\S/m)[0];
      const keys = [...triggers.matchAll(/^ {2}(\w+):/gm)].map((m) => m[1]);
      assert.ok(keys.every((k) => k === 'workflow_dispatch' || k === 'workflow_call'), `${name}: ${keys}`);
    }
  });

  it('hand a signing or store secret only to a step that passed its presence check', () => {
    for (const name of ['mobile-release.yml', 'desktop-release.yml']) {
      for (const line of read(name).split('\n')) {
        // `secrets.NAME` only: not `require-secrets.sh`, and not the step called `secrets`.
        if (!/(?<![\w.-])secrets\.(?!GITHUB_TOKEN)[A-Z]/.test(line) || line.trim().startsWith('#')) continue;
        assert.match(line, /(: \$\{\{ secrets\.\w+ != '' \}\}$)|(\$\{\{ steps\.\w+\.outputs\.complete == 'true' && secrets\.\w+ \|\| '' \}\}$)/, `${name}: ${line.trim()}`);
      }
    }
  });

  it('sign only when asked', () => {
    for (const name of ['mobile-release.yml', 'desktop-release.yml']) {
      const workflow = read(name);
      assert.match(workflow, /^ {6}sign:\n {8}description: .*\n {8}type: boolean\n {8}default: false$/m, name);
      const jobs = workflow.split(/^jobs:\n/m)[1].split(/^ {2}(?=[\w-]+:\n)/m);
      for (const job of jobs.filter((j) => j.includes('environment: production'))) {
        assert.match(job, /^ {4}if: (needs\.plan\.outputs\.sign == 'true'|inputs\.sign && .*)$/m, `${name}: ${job.split(':')[0]}`);
      }
    }
  });

  it('put no expression into a shell script', () => {
    for (const name of pipeline) {
      const lines = read(name).split('\n');
      for (let i = 0; i < lines.length; i++) {
        const block = lines[i].match(/^( *)(- )?run: (.*)$/);
        if (!block) continue;
        if (block[3] !== '|') {
          assert.doesNotMatch(block[3], /\$\{\{/, `${name}:${i + 1}`);
          continue;
        }
        const indent = block[1].length + (block[2] ? 2 : 0);
        for (let j = i + 1; j < lines.length && (lines[j].trim() === '' || lines[j].search(/\S/) > indent); j++) {
          assert.doesNotMatch(lines[j], /\$\{\{/, `${name}:${j + 1}`);
        }
      }
    }
  });
});
