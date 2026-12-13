const { execFileSync, spawnSync } = require('child_process')
const { mkdirSync, mkdtempSync, readFileSync, writeFileSync } = require('fs')
const http = require('http')
const { tmpdir } = require('os')
const { dirname, join } = require('path')

const test = require('ava')

const {
  BUILD,
  SKIP,
  getDeployRange,
  decideFromChangedFiles,
  resolveProjectName,
  decideFromNx,
  sameContent,
  publishedCommit,
  parseProjectList,
  globToRegExp,
  filterChangedFiles,
  commitsMention,
} = require('../src/affected')
const { run } = require('../bin/ignore')
const plugin = require('../src')

const options = { projectRoot: 'apps/shop', appsDir: 'apps' }

test('a change in the project itself builds', (t) => {
  const result = decideFromChangedFiles(
    ['apps/blog/src/a.ts', 'apps/shop/src/b.ts'],
    options,
  )
  t.is(result.decision, BUILD)
})

test('changes only in other apps skip', (t) => {
  const result = decideFromChangedFiles(
    ['apps/blog/src/a.ts', 'apps/admin/vite.config.ts'],
    options,
  )
  t.is(result.decision, SKIP)
})

test('a library change builds', (t) => {
  const result = decideFromChangedFiles(
    ['apps/blog/src/a.ts', 'libs/ui/src/button.tsx'],
    options,
  )
  t.is(result.decision, BUILD)
})

test('root config and lockfile changes build', (t) => {
  t.is(decideFromChangedFiles(['package-lock.json'], options).decision, BUILD)
  t.is(decideFromChangedFiles(['nx.json'], options).decision, BUILD)
})

test('an app whose name prefixes another app is not confused with it', (t) => {
  const result = decideFromChangedFiles(['apps/shop-admin/src/a.ts'], options)
  t.is(result.decision, SKIP)
})

test('ignored paths do not trigger a build', (t) => {
  const result = decideFromChangedFiles(['docs/setup.md', '.github/ci.yml'], {
    ...options,
    ignorePaths: ['docs/', '.github/'],
  })
  t.is(result.decision, SKIP)
})

test('ignored paths never hide a change in the project itself', (t) => {
  const result = decideFromChangedFiles(['apps/shop/README.md'], {
    ...options,
    ignorePaths: ['apps/'],
  })
  t.is(result.decision, BUILD)
})

test('the deploy range builds when there is nothing to compare', (t) => {
  t.is(getDeployRange({}).decision, BUILD)
  t.is(
    getDeployRange({ CACHED_COMMIT_REF: 'a', COMMIT_REF: 'a' }).decision,
    BUILD,
  )
  t.is(
    getDeployRange({
      CACHED_COMMIT_REF: 'a',
      COMMIT_REF: 'b',
      NX_FORCE_DEPLOYMENT: 'true',
    }).decision,
    BUILD,
  )
  t.deepEqual(getDeployRange({ CACHED_COMMIT_REF: 'a', COMMIT_REF: 'b' }), {
    base: 'a',
    head: 'b',
  })
})

test('nx decision matches the exact project name', (t) => {
  const known = ['shop', 'shop-admin', 'blog']
  t.is(decideFromNx('shop', ['shop-admin', 'blog'], known).decision, SKIP)
  t.is(decideFromNx('shop', ['blog', 'shop'], known).decision, BUILD)
})

test('nx decision builds a project nx does not know', (t) => {
  t.is(decideFromNx('dist', ['blog'], ['shop', 'blog']).decision, BUILD)
})

test('project name comes from PROJECT_NAME, then package dir, then publish dir', (t) => {
  const constants = {
    PACKAGE_PATH: 'apps/shop',
    PUBLISH_DIR: '/opt/build/repo/dist/apps/shop-web',
  }
  t.deepEqual(resolveProjectName({ PROJECT_NAME: 'blog' }, constants), {
    name: 'blog',
    source: 'PROJECT_NAME',
  })
  t.deepEqual(resolveProjectName({}, constants), {
    name: 'shop',
    source: 'package directory',
  })
  t.deepEqual(resolveProjectName({}, { PUBLISH_DIR: constants.PUBLISH_DIR }), {
    name: 'shop-web',
    source: 'publish directory',
  })
})

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

function commit(cwd, file) {
  mkdirSync(dirname(join(cwd, file)), { recursive: true })
  writeFileSync(join(cwd, file), String(Math.random()))
  git(cwd, 'add', '-A')
  git(cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', file)
  return git(cwd, 'rev-parse', 'HEAD')
}

function workspace() {
  const cwd = mkdtempSync(join(tmpdir(), 'nx-skip-build-'))
  git(cwd, 'init', '-q')
  return cwd
}

test('ignore command diffs the real deploy range', (t) => {
  const cwd = workspace()
  const first = commit(cwd, 'apps/shop/src/main.ts')
  const other = commit(cwd, 'apps/blog/src/main.ts')
  const lib = commit(cwd, 'libs/ui/index.ts')
  const env = { PROJECT_NAME: 'shop' }

  t.is(
    run({ ...env, CACHED_COMMIT_REF: first, COMMIT_REF: other }, cwd).decision,
    SKIP,
  )
  t.is(
    run({ ...env, CACHED_COMMIT_REF: other, COMMIT_REF: lib }, cwd).decision,
    BUILD,
  )
})

test('ignore command builds when PROJECT_NAME or the base commit is missing', (t) => {
  const cwd = workspace()
  const head = commit(cwd, 'apps/blog/src/main.ts')
  t.is(run({ CACHED_COMMIT_REF: 'x', COMMIT_REF: head }, cwd).decision, BUILD)
  t.is(
    run(
      {
        PROJECT_NAME: 'shop',
        CACHED_COMMIT_REF: '0123456789abcdef0123456789abcdef01234567',
        COMMIT_REF: head,
      },
      cwd,
    ).decision,
    BUILD,
  )
})

test('ignore command exits 0 to skip and 1 to build', (t) => {
  const cwd = workspace()
  const first = commit(cwd, 'apps/shop/src/main.ts')
  const other = commit(cwd, 'apps/blog/src/main.ts')
  const bin = join(__dirname, '..', 'bin', 'ignore.js')
  const exec = (project) =>
    spawnSync(process.execPath, [bin], {
      cwd,
      env: {
        ...process.env,
        PROJECT_NAME: project,
        CACHED_COMMIT_REF: first,
        COMMIT_REF: other,
      },
    }).status

  t.is(exec('shop'), 0)
  t.is(exec('blog'), 1)
})

async function runPlugin(cwd, env, constants = {}, inputs = {}) {
  const saved = { ...process.env }
  const savedCwd = process.cwd()
  Object.assign(process.env, env)
  process.chdir(cwd)
  let cancelled = false
  try {
    await plugin.onPreBuild({
      utils: { build: { cancelBuild: () => (cancelled = true) } },
      constants: { PUBLISH_DIR: 'dist/apps/shop', ...constants },
      inputs,
    })
  } finally {
    process.chdir(savedCwd)
    process.env = saved
  }
  return cancelled
}

// A fake nx: `nx show projects` lists every project; with --affected only blog
// and shop-admin. It records the --base it was given in nx-base.txt.
function fakeNx(cwd) {
  const nx = join(cwd, 'node_modules', '.bin', 'nx')
  mkdirSync(dirname(nx), { recursive: true })
  writeFileSync(
    nx,
    '#!/bin/sh\nif [ "$3" = "--affected" ]; then echo "$4" > nx-base.txt; printf "blog\\nshop-admin\\n"; else printf "shop\\nblog\\nshop-admin\\n"; fi\n',
    { mode: 0o755 },
  )
}

test.serial(
  'plugin cancels only projects nx does not report as affected',
  async (t) => {
    const cwd = workspace()
    const first = commit(cwd, 'apps/shop/src/main.ts')
    const other = commit(cwd, 'apps/blog/src/main.ts')
    fakeNx(cwd)
    const range = { CACHED_COMMIT_REF: first, COMMIT_REF: other }

    t.true(await runPlugin(cwd, { ...range, PROJECT_NAME: 'shop' }))
    // No PROJECT_NAME: the publish dir dist/apps/shop names the project.
    t.true(await runPlugin(cwd, range))
    t.false(await runPlugin(cwd, { ...range, PROJECT_NAME: 'blog' }))
    t.false(await runPlugin(cwd, { ...range, PROJECT_NAME: 'unknown' }))
  },
)

// What Netlify does once the build cache is gone: CACHED_COMMIT_REF is the
// merged branch's tip, so nx sees no change and every site used to cancel.
function mergeWorkspace() {
  const cwd = workspace()
  commit(cwd, 'apps/shop/src/main.ts')
  git(cwd, 'checkout', '-qb', 'staging')
  commit(cwd, 'apps/shop/src/feature.ts')
  git(cwd, 'checkout', '-q', '-')
  commit(cwd, 'README.md')
  git(cwd, 'checkout', '-q', 'staging')
  git(cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', 'merge', '-q', '-')
  git(cwd, 'checkout', '-q', '-')
  git(
    cwd,
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@t',
    'merge',
    '-q',
    '--no-ff',
    '-m',
    'release',
    'staging',
  )
  const tip = git(cwd, 'rev-parse', 'staging')
  return { cwd, tip, merge: git(cwd, 'rev-parse', 'HEAD') }
}

test('sameContent spots a base with the same files as the head', (t) => {
  const { cwd, tip, merge } = mergeWorkspace()
  t.true(sameContent(tip, merge, cwd))
  t.false(sameContent(git(cwd, 'rev-parse', `${merge}^1`), merge, cwd))
})

test.serial(
  'plugin builds when the base has the same files as the head',
  async (t) => {
    const { cwd, tip, merge } = mergeWorkspace()
    fakeNx(cwd)
    t.false(
      await runPlugin(cwd, {
        PROJECT_NAME: 'shop',
        CACHED_COMMIT_REF: tip,
        COMMIT_REF: merge,
      }),
    )
  },
)

test('ignore command builds when no file changed between base and head', (t) => {
  const { cwd, tip, merge } = mergeWorkspace()
  t.is(
    run(
      { PROJECT_NAME: 'shop', CACHED_COMMIT_REF: tip, COMMIT_REF: merge },
      cwd,
    ).decision,
    BUILD,
  )
})

async function siteApi(t, status, body) {
  const server = http.createServer((request, response) => {
    t.is(request.headers.authorization, 'Bearer token')
    t.is(request.url, '/api/v1/sites/site')
    response.writeHead(status)
    response.end(JSON.stringify(body))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.teardown(() => server.close())
  return {
    SITE_ID: 'site',
    NETLIFY_API_TOKEN: 'token',
    NETLIFY_API_HOST: `http://127.0.0.1:${server.address().port}`,
  }
}

test('publishedCommit reads the live deploy on production builds only', async (t) => {
  const constants = await siteApi(t, 200, {
    published_deploy: { commit_ref: 'abc' },
  })
  t.is(await publishedCommit({ CONTEXT: 'production' }, constants), 'abc')
  t.is(await publishedCommit({ CONTEXT: 'deploy-preview' }, constants), null)
  t.is(
    await publishedCommit(
      { CONTEXT: 'production' },
      { ...constants, NETLIFY_API_TOKEN: undefined },
    ),
    null,
  )
})

test('publishedCommit falls back to null when the API fails', async (t) => {
  const constants = await siteApi(t, 500, {})
  t.is(await publishedCommit({ CONTEXT: 'production' }, constants), null)
})

test.serial(
  'plugin compares against the published deploy on production builds',
  async (t) => {
    const cwd = workspace()
    const live = commit(cwd, 'apps/shop/src/main.ts')
    commit(cwd, 'apps/blog/src/main.ts')
    const head = commit(cwd, 'apps/blog/src/other.ts')
    fakeNx(cwd)
    const constants = await siteApi(t, 200, {
      published_deploy: { commit_ref: live },
    })
    await runPlugin(
      cwd,
      {
        PROJECT_NAME: 'shop',
        CONTEXT: 'production',
        CACHED_COMMIT_REF: 'stale',
        COMMIT_REF: head,
      },
      constants,
    )
    t.is(
      readFileSync(join(cwd, 'nx-base.txt'), 'utf8').trim(),
      `--base=${live}`,
    )
  },
)

test.serial(
  'plugin builds instead of cancelling when nx cannot run',
  async (t) => {
    const cwd = workspace()
    const first = commit(cwd, 'apps/shop/src/main.ts')
    const other = commit(cwd, 'apps/blog/src/main.ts')
    t.false(
      await runPlugin(cwd, {
        PROJECT_NAME: 'shop',
        CACHED_COMMIT_REF: first,
        COMMIT_REF: other,
      }),
    )
  },
)

test('project lists are read one per line or as a JSON array', (t) => {
  t.deepEqual(parseProjectList('shop\nblog\n'), ['shop', 'blog'])
  t.deepEqual(parseProjectList('["shop","blog"]\n'), ['shop', 'blog'])
  t.deepEqual(parseProjectList(''), [])
})

test('globs match from the repository root', (t) => {
  t.true(globToRegExp('package.json').test('package.json'))
  t.false(globToRegExp('package.json').test('apps/shop/package.json'))
  t.true(globToRegExp('**/*.md').test('README.md'))
  t.true(globToRegExp('**/*.md').test('apps/shop/docs/a.md'))
  t.true(globToRegExp('libs/*/vite.config.ts').test('libs/ui/vite.config.ts'))
  t.false(
    globToRegExp('libs/*/vite.config.ts').test('libs/ui/src/vite.config.ts'),
  )
  t.true(globToRegExp('libs/**').test('libs/ui/src/a.ts'))
  t.false(globToRegExp('package.json').test('packageXjson'))
})

test('filterChangedFiles drops ignored files and deleted projects only', (t) => {
  const existing = new Set(['apps/shop', 'libs/ui'])
  const result = filterChangedFiles(
    [
      'package.json',
      'package-lock.json',
      'apps/shop/src/a.ts',
      'apps/old/project.json',
      'libs/gone/src/index.ts',
      'libs/ui/src/b.ts',
      'tsconfig.base.json',
    ],
    {
      ignoreFiles: ['package.json', 'package-lock.json'],
      ignoreDeletedProjects: true,
    },
    (dir) => existing.has(dir),
  )
  t.deepEqual(result.kept, [
    'apps/shop/src/a.ts',
    'libs/ui/src/b.ts',
    'tsconfig.base.json',
  ])
  t.deepEqual(result.ignored, ['package.json', 'package-lock.json'])
  t.deepEqual(result.deleted, [
    'apps/old/project.json',
    'libs/gone/src/index.ts',
  ])
})

test('deleted projects are kept unless ignoreDeletedProjects is on', (t) => {
  const result = filterChangedFiles(['apps/old/project.json'], {}, () => false)
  t.deepEqual(result.kept, ['apps/old/project.json'])
})

test('commitsMention finds the marker in any message of the range', (t) => {
  const cwd = workspace()
  const first = commit(cwd, 'apps/shop/src/main.ts')
  commit(cwd, 'apps/blog/src/main.ts')
  git(
    cwd,
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@t',
    'commit',
    '-q',
    '--allow-empty',
    '-m',
    'chore: bump react [Deploy All]',
  )
  const head = git(cwd, 'rev-parse', 'HEAD')
  t.true(commitsMention(first, head, '[deploy all]', cwd))
  t.false(commitsMention(first, head, '', cwd))
  t.false(
    commitsMention(first, git(cwd, 'rev-parse', 'HEAD^'), '[deploy all]', cwd),
  )
})

// A fake nx that answers --files with the apps those files sit in.
function fakeNxByFiles(cwd) {
  const nx = join(cwd, 'node_modules', '.bin', 'nx')
  mkdirSync(dirname(nx), { recursive: true })
  writeFileSync(
    nx,
    [
      '#!/bin/sh',
      'case "$4" in',
      '  --files=*) printf "%s" "${4#--files=}" | tr "," "\\n" | sed -n "s#^apps/\\([^/]*\\)/.*#\\1#p" | sort -u ;;',
      '  --base=*) printf "shop\\nblog\\n" ;;',
      '  *) printf "shop\\nblog\\n" ;;',
      'esac',
      '',
    ].join('\n'),
    { mode: 0o755 },
  )
}

test.serial(
  'ignoreFiles keeps a lockfile bump from building other apps',
  async (t) => {
    const cwd = workspace()
    const first = commit(cwd, 'apps/shop/src/main.ts')
    commit(cwd, 'package.json')
    commit(cwd, 'package-lock.json')
    const head = commit(cwd, 'apps/blog/src/main.ts')
    fakeNxByFiles(cwd)
    const range = { CACHED_COMMIT_REF: first, COMMIT_REF: head }
    const inputs = { ignoreFiles: ['package.json', 'package-lock.json'] }

    t.true(await runPlugin(cwd, { ...range, PROJECT_NAME: 'shop' }, {}, inputs))
    t.false(
      await runPlugin(cwd, { ...range, PROJECT_NAME: 'blog' }, {}, inputs),
    )
    // Without the input nx sees every change and shop builds too.
    t.false(await runPlugin(cwd, { ...range, PROJECT_NAME: 'shop' }))
  },
)

test.serial('the deploy-all marker builds a site nx would skip', async (t) => {
  const cwd = workspace()
  const first = commit(cwd, 'apps/shop/src/main.ts')
  commit(cwd, 'apps/blog/src/main.ts')
  git(
    cwd,
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@t',
    'commit',
    '-q',
    '--allow-empty',
    '-m',
    'chore: upgrade vite [deploy all]',
  )
  const head = git(cwd, 'rev-parse', 'HEAD')
  fakeNxByFiles(cwd)
  const env = {
    CACHED_COMMIT_REF: first,
    COMMIT_REF: head,
    PROJECT_NAME: 'shop',
  }
  const inputs = { ignoreFiles: ['package.json'] }

  t.false(await runPlugin(cwd, env, {}, inputs))
  t.true(await runPlugin(cwd, env, {}, { ...inputs, deployAllMarker: '' }))
})
