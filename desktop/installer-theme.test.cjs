'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = __dirname;
const pkg = require('./package.json');

test('instalador Soft Dark tem artes NSIS válidas e preserva modo assistido', () => {
  assert.equal(pkg.version, '1.0.0');
  const nsis = pkg.build.nsis;
  assert.equal(nsis.oneClick, false);
  assert.equal(nsis.allowToChangeInstallationDirectory, true);
  assert.equal(nsis.createDesktopShortcut, true);
  assert.equal(nsis.createStartMenuShortcut, true);

  const expected = [
    [nsis.installerSidebar, 164, 314],
    [nsis.installerHeader, 150, 57],
  ];
  for (const [filename, width, height] of expected) {
    const bitmap = fs.readFileSync(path.join(root, filename));
    assert.equal(bitmap.toString('ascii', 0, 2), 'BM');
    assert.equal(bitmap.readInt32LE(18), width);
    assert.equal(bitmap.readInt32LE(22), height);
    assert.equal(bitmap.readUInt16LE(28), 24);
  }
  const script = fs.readFileSync(path.join(root, nsis.include), 'utf8');
  assert.match(script, /MUI_BGCOLOR\s+"191B24"/);
  assert.match(script, /MUI_INSTFILESPAGE_PROGRESSBAR colored/);
  assert.match(script, /customWelcomePage/);
  assert.match(script, /MUI_PAGE_WELCOME/);
  assert.match(script, /DwmSetWindowAttribute/);
});
