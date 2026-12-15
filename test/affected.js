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
  envChangedSince,
  parseProjectList,
  removedProjectRoots,
  withoutRemovedProjects,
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

// A fake Netlify API: the site, and its account's environment variables.
async function netlifyApi(t, { live, vars, envStatus = 200 }) {
  const requests = []
  const server = http.createServer((request, response) => {
    requests.push(request.url)
    t.is(request.headers.authorization, 'Bearer token')
    if (request.url === '/api/v1/sites/site') {
      response.writeHead(200)
      response.end(
        JSON.stringify({
          account_id: 'acct',
          published_deploy: {
            commit_ref: live,
            created_at: '2026-12-01T10:00:00.000Z',
          },
        }),
      )
      return
    }
    response.writeHead(envStatus)
    response.end(JSON.stringify(vars))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.teardown(() => server.close())
  return {
    requests,
    constants: {
      SITE_ID: 'site',
      NETLIFY_API_TOKEN: 'token',
      NETLIFY_API_HOST: `http://127.0.0.1:${server.address().port}`,
    },
  }
}

const OLD_VAR = { key: 'API_URL', updated_at: '2026-11-30T09:00:00.000Z' }
const NEW_VAR = { key: 'FEATURE_FLAG', updated_at: '2026-12-02T09:00:00.000Z' }

test('envChangedSince lists the variables updated after the deploy', async (t) => {
  const { constants, requests } = await netlifyApi(t, {
    vars: [OLD_VAR, NEW_VAR],
  })
  const deploy = {
    siteId: 'site',
    accountId: 'acct',
    createdAt: '2026-12-01T10:00:00.000Z',
  }
  t.deepEqual(await envChangedSince(deploy, constants), ['FEATURE_FLAG'])
  t.is(
    requests[0],
    '/api/v1/accounts/acct/env?site_id=site&context_name=production&scope=builds',
  )
  t.is(
    await envChangedSince({ ...deploy, accountId: undefined }, constants),
    null,
  )
})

test('envChangedSince resolves null when the API fails', async (t) => {
  const { constants } = await netlifyApi(t, { vars: {}, envStatus: 403 })
  t.is(
    await envChangedSince(
      { siteId: 'site', accountId: 'acct', createdAt: '2026-12-01T10:00:00Z' },
      constants,
    ),
    null,
  )
})

test.serial(
  'plugin builds an unaffected project when a variable changed since the live deploy',
  async (t) => {
    const cwd = workspace()
    const live = commit(cwd, 'apps/shop/src/main.ts')
    commit(cwd, 'apps/blog/src/main.ts')
    const head = commit(cwd, 'apps/blog/src/other.ts')
    fakeNx(cwd)
    const env = {
      PROJECT_NAME: 'shop',
      CONTEXT: 'production',
      COMMIT_REF: head,
    }

    const changed = await netlifyApi(t, { live, vars: [OLD_VAR, NEW_VAR] })
    t.false(await runPlugin(cwd, env, changed.constants))

    const unchanged = await netlifyApi(t, { live, vars: [OLD_VAR] })
    t.true(await runPlugin(cwd, env, unchanged.constants))

    // Variables that cannot be read leave the decision to git.
    const failing = await netlifyApi(t, { live, vars: {}, envStatus: 403 })
    t.true(await runPlugin(cwd, env, failing.constants))
  },
)

test('project lists are read one per line or as a JSON array', (t) => {
  t.deepEqual(parseProjectList('shop\nblog\n'), ['shop', 'blog'])
  t.deepEqual(parseProjectList('["shop","blog"]\n'), ['shop', 'blog'])
  t.deepEqual(parseProjectList(''), [])
})

function remove(cwd, dir) {
  git(cwd, 'rm', '-rq', dir)
  git(
    cwd,
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@t',
    'commit',
    '-qm',
    `rm ${dir}`,
  )
  return git(cwd, 'rev-parse', 'HEAD')
}

test('removedProjectRoots finds projects whose project.json and directory are gone', (t) => {
  const cwd = workspace()
  commit(cwd, 'project.json')
  commit(cwd, 'apps/old/project.json')
  commit(cwd, 'apps/old/src/main.ts')
  commit(cwd, 'packages/deep/lib/project.json')
  commit(cwd, 'apps/kept/project.json')
  const base = commit(cwd, 'apps/kept/src/main.ts')
  remove(cwd, 'apps/old')
  remove(cwd, 'packages/deep')
  // A project.json deleted while its directory stays (nx can still infer a
  // project from package.json) is not a removed project.
  remove(cwd, 'apps/kept/project.json')
  // Nor is the workspace root.
  const head = remove(cwd, 'project.json')

  t.deepEqual(removedProjectRoots(base, head, cwd).sort(), [
    'apps/old',
    'packages/deep/lib',
  ])
  t.deepEqual(removedProjectRoots(base, base, cwd), [])
})

test('withoutRemovedProjects drops only the files under a removed root', (t) => {
  t.deepEqual(
    withoutRemovedProjects(
      [
        'apps/old/project.json',
        'apps/old/src/a.ts',
        'apps/older/src/b.ts',
        'apps/shop/src/c.ts',
        'package.json',
      ],
      ['apps/old'],
    ),
    ['apps/older/src/b.ts', 'apps/shop/src/c.ts', 'package.json'],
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
  'removing a project does not build the sites it never touched',
  async (t) => {
    const cwd = workspace()
    commit(cwd, 'apps/old/project.json')
    const first = commit(cwd, 'apps/shop/src/main.ts')
    commit(cwd, 'apps/blog/src/main.ts')
    const head = remove(cwd, 'apps/old')
    fakeNxByFiles(cwd)
    const range = { CACHED_COMMIT_REF: first, COMMIT_REF: head }

    // On by default: nx sees only apps/blog, so shop skips and blog builds.
    t.true(await runPlugin(cwd, { ...range, PROJECT_NAME: 'shop' }))
    t.false(await runPlugin(cwd, { ...range, PROJECT_NAME: 'blog' }))
    // Turned off, nx diffs the whole range and marks every project.
    t.false(
      await runPlugin(
        cwd,
        { ...range, PROJECT_NAME: 'shop' },
        {},
        { ignoreDeletedProjects: false },
      ),
    )
  },
)

test.serial(
  'a change that removes no project keeps the base and head diff',
  async (t) => {
    const cwd = workspace()
    const first = commit(cwd, 'apps/shop/src/main.ts')
    const head = commit(cwd, 'apps/blog/src/main.ts')
    fakeNxByFiles(cwd)

    // The --base answer lists shop; a --files answer would not.
    t.false(
      await runPlugin(cwd, {
        CACHED_COMMIT_REF: first,
        COMMIT_REF: head,
        PROJECT_NAME: 'shop',
      }),
    )
  },
)
