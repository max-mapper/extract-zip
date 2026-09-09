const extract = require('../')
const fs = require('fs-extra')
const os = require('os')
const path = require('path')
const test = require('ava')
const yazl = require('yazl')

const catsZip = path.join(__dirname, 'cats.zip')
const githubZip = path.join(__dirname, 'github.zip')
const noPermissionsZip = path.join(__dirname, 'no-permissions.zip')
const subdirZip = path.join(__dirname, 'file-in-subdir-without-subdir-entry.zip')
const symlinkDestZip = path.join(__dirname, 'symlink-dest.zip')
const symlinkZip = path.join(__dirname, 'symlink.zip')
const brokenZip = path.join(__dirname, 'broken.zip')

const relativeTarget = './cats'

// stat mode constants for entries written into the generated fixtures
const SYMLINK_MODE = 0o120755
const FILE_MODE = 0o100644

// Builds a zip on the fly, so that malicious archives are readable in the test
// source instead of being opaque binary fixtures. A symlink entry is a regular
// entry whose contents are the link target and whose mode has S_IFLNK set.
async function createZip (zipPath, entries) {
  const zipfile = new yazl.ZipFile()
  for (const entry of entries) {
    zipfile.addBuffer(Buffer.from(entry.contents), entry.name, { mode: entry.mode || FILE_MODE })
  }
  zipfile.end()

  await new Promise((resolve, reject) => {
    zipfile.outputStream
      .pipe(fs.createWriteStream(zipPath))
      .on('close', resolve)
      .on('error', reject)
  })

  return zipPath
}

// Creates an extraction target directory, an `outside.txt` file that lives next
// to (i.e. outside of) that target, and a zip built from the entries returned by
// `entriesFor`, which is called with those paths.
async function zipFixture (t, suffix, entriesFor) {
  const tmpPath = await mkdtemp(t, suffix)
  const dirPath = path.join(tmpPath, 'target')
  const outsidePath = path.join(tmpPath, 'outside.txt')
  await fs.mkdir(dirPath)
  await fs.writeFile(outsidePath, 'original contents')
  const zipPath = await createZip(path.join(tmpPath, `${suffix}.zip`), entriesFor({ dirPath, outsidePath }))
  return { dirPath, outsidePath, zipPath }
}

async function assertContents (t, pathToCheck, expected, message) {
  t.is(await fs.readFile(pathToCheck, 'utf8'), expected, message)
}

async function mkdtemp (t, suffix) {
  return fs.mkdtemp(path.join(os.tmpdir(), `extract-zip-${suffix}`))
}

async function tempExtract (t, suffix, zipPath) {
  const dirPath = await mkdtemp(t, suffix)
  await extract(zipPath, { dir: dirPath })
  return dirPath
}

async function pathExists (t, pathToCheck, message) {
  const exists = await fs.pathExists(pathToCheck)
  t.true(exists, message)
}

async function pathDoesntExist (t, pathToCheck, message) {
  const exists = await fs.pathExists(pathToCheck)
  t.false(exists, message)
}

async function assertPermissions (t, pathToCheck, expectedMode) {
  const stats = await fs.stat(pathToCheck)
  const actualMode = (stats.mode & 0o777)
  t.is(actualMode, expectedMode)
}

test('files', async t => {
  const dirPath = await tempExtract(t, 'files', catsZip)
  await pathExists(t, path.join(dirPath, 'cats', 'gJqEYBs.jpg'), 'file created')
})

test('symlinks', async t => {
  const dirPath = await tempExtract(t, 'symlinks', catsZip)
  const symlink = path.join(dirPath, 'cats', 'orange_symlink')

  await pathExists(t, path.join(dirPath, 'cats'), 'directory created')
  await pathExists(t, symlink, `symlink created: ${symlink}`)

  const stats = await fs.lstat(symlink)
  t.truthy(stats.isSymbolicLink(), 'symlink is valid')
  const linkPath = await fs.readlink(symlink)
  t.is(linkPath, 'orange')
})

test('directories', async t => {
  const dirPath = await tempExtract(t, 'directories', catsZip)
  const dirWithContent = path.join(dirPath, 'cats', 'orange')
  const dirWithoutContent = path.join(dirPath, 'cats', 'empty')

  await pathExists(t, dirWithContent, 'directory created')

  const filesWithContent = await fs.readdir(dirWithContent)
  t.not(filesWithContent.length, 0, 'directory has files')

  await pathExists(t, dirWithoutContent, 'empty directory created')

  const filesWithoutContent = await fs.readdir(dirWithoutContent)
  t.is(filesWithoutContent.length, 0, 'empty directory has no files')
})

test('verify github zip extraction worked', async t => {
  const dirPath = await tempExtract(t, 'verify-extraction', githubZip)
  await pathExists(t, path.join(dirPath, 'extract-zip-master', 'test'), 'folder created')
  if (process.platform !== 'win32') {
    await assertPermissions(t, path.join(dirPath, 'extract-zip-master', 'test'), 0o755)
  }
})

test('opts.onEntry', async t => {
  const dirPath = await mkdtemp(t, 'onEntry')
  const actualEntries = []
  const expectedEntries = [
    'symlink/',
    'symlink/foo.txt',
    'symlink/foo_symlink.txt'
  ]
  const onEntry = function (entry) {
    actualEntries.push(entry.fileName)
  }
  await extract(symlinkZip, { dir: dirPath, onEntry })
  t.deepEqual(actualEntries, expectedEntries, 'entries should match')
})

test('relative target directory', async t => {
  await fs.remove(relativeTarget)
  await t.throwsAsync(extract(catsZip, { dir: relativeTarget }), {
    message: 'Target directory is expected to be absolute'
  })
  await pathDoesntExist(t, path.join(__dirname, relativeTarget), 'folder not created')
  await fs.remove(relativeTarget)
})

if (process.platform !== 'win32') {
  test('symlink destination disallowed', async t => {
    const dirPath = await mkdtemp(t, 'symlink-destination-disallowed')
    await pathDoesntExist(t, path.join(dirPath, 'file.txt'), "file doesn't exist at symlink target")

    // symlink-dest.zip contains a `symlink-dest/aaa -> /tmp` entry, which is
    // now rejected before the symlink itself is created
    await t.throwsAsync(extract(symlinkDestZip, { dir: dirPath }), {
      message: /Out of bound symlink target ".*?" found while processing file symlink-dest\/aaa/
    })
  })

  test('no file created out of bound', async t => {
    const dirPath = await mkdtemp(t, 'out-of-bounds-file')
    await t.throwsAsync(extract(symlinkDestZip, { dir: dirPath }))

    const symlinkDestDir = path.join(dirPath, 'symlink-dest')

    await pathExists(t, symlinkDestDir, 'target folder created')
    await pathDoesntExist(t, path.join(symlinkDestDir, 'aaa'), 'out of bound symlink not created')
    await pathDoesntExist(t, path.join(symlinkDestDir, 'ccc/file.txt'), 'file not created in original folder')
    await pathDoesntExist(t, path.join(dirPath, 'file.txt'), 'file not created in symlink target')
  })

  test('defaultDirMode', async t => {
    const dirPath = await mkdtemp(t, 'default-dir-mode')
    const defaultDirMode = 0o700
    await extract(githubZip, { dir: dirPath, defaultDirMode })
    await assertPermissions(t, path.join(dirPath, 'extract-zip-master', 'test'), defaultDirMode)
  })

  test('defaultFileMode not set', async t => {
    const dirPath = await mkdtemp(t, 'default-file-mode')
    await extract(noPermissionsZip, { dir: dirPath })
    await assertPermissions(t, path.join(dirPath, 'folder', 'file.txt'), 0o644)
  })

  test('defaultFileMode', async t => {
    const dirPath = await mkdtemp(t, 'default-file-mode')
    const defaultFileMode = 0o600
    await extract(noPermissionsZip, { dir: dirPath, defaultFileMode })
    await assertPermissions(t, path.join(dirPath, 'folder', 'file.txt'), defaultFileMode)
  })
}

test('files in subdirs where the subdir does not have its own entry is extracted', async t => {
  const dirPath = await tempExtract(t, 'subdir-file', subdirZip)
  await pathExists(t, path.join(dirPath, 'foo', 'bar'), 'file created')
})

test('extract broken zip', async t => {
  const dirPath = await mkdtemp(t, 'broken-zip')
  await t.throwsAsync(extract(brokenZip, { dir: dirPath }), {
    message: 'invalid central directory file header signature: 0x2014b00'
  })
})

test('symlink entry with an absolute target is rejected', async t => {
  const { dirPath, outsidePath, zipPath } = await zipFixture(t, 'symlink-absolute-target', ({ outsidePath }) => [
    { name: 'link', contents: outsidePath, mode: SYMLINK_MODE }
  ])

  await t.throwsAsync(extract(zipPath, { dir: dirPath }), {
    message: /Out of bound symlink target ".*?" found while processing file link/
  })
  await pathDoesntExist(t, path.join(dirPath, 'link'), 'symlink not created')
  await assertContents(t, outsidePath, 'original contents', 'file outside the target directory untouched')
})

test('symlink entry with a relative target outside of the target directory is rejected', async t => {
  const { dirPath, outsidePath, zipPath } = await zipFixture(t, 'symlink-relative-target', () => [
    { name: 'nested/link', contents: '../../outside.txt', mode: SYMLINK_MODE }
  ])

  await t.throwsAsync(extract(zipPath, { dir: dirPath }), {
    message: /Out of bound symlink target "\.\.\/\.\.\/outside.txt" found while processing file nested\/link/
  })
  await pathDoesntExist(t, path.join(dirPath, 'nested', 'link'), 'symlink not created')
  await assertContents(t, outsidePath, 'original contents', 'file outside the target directory untouched')
})

test('entry writing through a symlink from the same archive is rejected', async t => {
  // CVE-2026-19693 / CVE-2026-56876: a symlink entry pointing outside of the
  // target directory, followed by a file entry of the same name, made the
  // write follow the symlink and clobber a file outside of the target
  const { dirPath, outsidePath, zipPath } = await zipFixture(t, 'symlink-write-through', ({ outsidePath }) => [
    { name: 'evil', contents: outsidePath, mode: SYMLINK_MODE },
    { name: 'evil', contents: 'overwritten by the archive' }
  ])

  await t.throwsAsync(extract(zipPath, { dir: dirPath }), {
    message: /Out of bound symlink target ".*?outside.txt" found while processing file evil/
  })
  await assertContents(t, outsidePath, 'original contents', 'file outside the target directory untouched')
})

test('existing files are overwritten', async t => {
  const { dirPath, zipPath } = await zipFixture(t, 'overwrite-existing', () => [
    { name: 'file.txt', contents: 'archive contents' }
  ])
  await fs.writeFile(path.join(dirPath, 'file.txt'), 'previous contents')

  await extract(zipPath, { dir: dirPath })

  await assertContents(t, path.join(dirPath, 'file.txt'), 'archive contents', 'existing file overwritten')
})

if (process.platform !== 'win32') {
  test('symlink entries pointing inside the target directory are extracted', async t => {
    const { dirPath, zipPath } = await zipFixture(t, 'symlink-inside-target', () => [
      { name: 'nested/file.txt', contents: 'inside contents' },
      { name: 'nested/deeper/link', contents: '../file.txt', mode: SYMLINK_MODE }
    ])

    await extract(zipPath, { dir: dirPath })

    const symlink = path.join(dirPath, 'nested', 'deeper', 'link')
    const stats = await fs.lstat(symlink)
    t.true(stats.isSymbolicLink(), 'symlink is valid')
    t.is(await fs.readlink(symlink), '../file.txt')
    await assertContents(t, symlink, 'inside contents', 'symlink resolves to the extracted file')
  })

  test('a pre-existing symlink in the target directory is not written through', async t => {
    const { dirPath, outsidePath, zipPath } = await zipFixture(t, 'preexisting-symlink', () => [
      { name: 'evil', contents: 'overwritten by the archive' }
    ])
    await fs.symlink(outsidePath, path.join(dirPath, 'evil'))

    await extract(zipPath, { dir: dirPath })

    await assertContents(t, outsidePath, 'original contents', 'file outside the target directory untouched')
    const stats = await fs.lstat(path.join(dirPath, 'evil'))
    t.false(stats.isSymbolicLink(), 'symlink replaced by a regular file')
    await assertContents(t, path.join(dirPath, 'evil'), 'overwritten by the archive', 'entry extracted in place')
  })

  test('a pre-existing symlink is not used as a directory to extract into', async t => {
    const { dirPath, outsidePath, zipPath } = await zipFixture(t, 'preexisting-symlink-dir', () => [
      { name: 'evil/file.txt', contents: 'written outside of the target directory' }
    ])
    const outsideDir = path.dirname(outsidePath)
    await fs.symlink(outsideDir, path.join(dirPath, 'evil'))

    await t.throwsAsync(extract(zipPath, { dir: dirPath }), {
      message: /Out of bound path ".*?" found while processing file evil\/file.txt/
    })
    await pathDoesntExist(t, path.join(outsideDir, 'file.txt'), 'file not created outside of the target directory')
  })

  test('a pre-existing symlink in the target directory is replaced by a symlink entry', async t => {
    const { dirPath, outsidePath, zipPath } = await zipFixture(t, 'preexisting-symlink-replaced', () => [
      { name: 'file.txt', contents: 'inside contents' },
      { name: 'link', contents: 'file.txt', mode: SYMLINK_MODE }
    ])
    await fs.symlink(outsidePath, path.join(dirPath, 'link'))

    await extract(zipPath, { dir: dirPath })

    t.is(await fs.readlink(path.join(dirPath, 'link')), 'file.txt', 'symlink target replaced')
    await assertContents(t, outsidePath, 'original contents', 'file outside the target directory untouched')
  })
}
