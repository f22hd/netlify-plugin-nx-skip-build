const { execFileSync } = require('child_process')
const { existsSync } = require('fs')
const http = require('http')
const https = require('https')
const { basename, join } = require('path')

const BUILD = 'build'
const SKIP = 'skip'

// Shared by the build plugin and the `ignore` command. Every answer that is not
// a confident "nothing this project depends on changed" is BUILD: a skipped
// deploy that should have shipped is worse than a build that was not needed.
function getDeployRange(env) {
  if (env.NX_FORCE_DEPLOYMENT === 'true') {
    return { decision: BUILD, reason: 'NX_FORCE_DEPLOYMENT is true' }
  }
  const base = env.CACHED_COMMIT_REF
  const head = env.COMMIT_REF
  if (!base || !head) {
    return { decision: BUILD, reason: 'no previous deploy to compare against' }
  }
  if (base === head) {
    return {
      decision: BUILD,
      reason: 'first deploy, or a redeploy of the same commit',
    }
  }
  return { base, head }
}

function parseList(value) {
  return (value || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
}

function withSlash(dir) {
  return dir.replace(/\/+$/, '') + '/'
}

// Pre-install check: it only sees file paths, so the only changes it may
// ignore are ones inside ANOTHER project's directory (Nx apps cannot import
// each other) and paths the user listed as irrelevant. Libraries, root config
// and lockfiles always mean BUILD; the nx check in onPreBuild refines those.
function decideFromChangedFiles(files, options) {
  const projectRoot = withSlash(options.projectRoot)
  const appsDir = withSlash(options.appsDir || 'apps')
  const ignorePaths = options.ignorePaths || []

  // A new commit with no changed files means the base is not the commit the
  // site last deployed (see sameContent), so there is nothing to trust.
  if (files.length === 0) {
    return {
      decision: BUILD,
      reason: 'no file differs from the base commit, so it cannot be trusted',
    }
  }
  const relevant = files.find((file) => {
    if (file.startsWith(projectRoot)) return true
    if (ignorePaths.some((path) => file.startsWith(path))) return false
    return !file.startsWith(appsDir)
  })
  if (relevant) {
    return { decision: BUILD, reason: `${relevant} changed` }
  }
  return {
    decision: SKIP,
    reason: `all ${files.length} changed files are outside ${projectRoot}`,
  }
}

function changedFiles(base, head, cwd) {
  const output = execFileSync(
    'git',
    ['diff', '--name-only', '--no-renames', base, head],
    { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  )
  return output.split('\n').filter(Boolean)
}

// The nx project a site deploys. Netlify sets no variable for it, so it is
// derived from what Netlify does pass the plugin: the package directory
// (`apps/<app>`) or the publish directory (`dist/apps/<app>`). PROJECT_NAME
// overrides both.
function resolveProjectName(env, constants) {
  if (env.PROJECT_NAME) {
    return { name: env.PROJECT_NAME, source: 'PROJECT_NAME' }
  }
  if (constants.PACKAGE_PATH) {
    return {
      name: basename(constants.PACKAGE_PATH),
      source: 'package directory',
    }
  }
  return { name: basename(constants.PUBLISH_DIR), source: 'publish directory' }
}

function decideFromNx(project, affected, known) {
  // A derived name that is not an nx project would never appear in the
  // affected list, so cancelling on it would stop the site deploying for good.
  if (!known.includes(project)) {
    return {
      decision: BUILD,
      reason: `${project} is not an nx project in this workspace; set PROJECT_NAME to the project this site deploys`,
    }
  }
  if (affected.includes(project)) {
    return { decision: BUILD, reason: `${project} is affected` }
  }
  return {
    decision: SKIP,
    reason: `${project} was not affected by the latest changes`,
  }
}

function runNx(args, cwd) {
  const localNx = join(cwd, 'node_modules', '.bin', 'nx')
  const [command, prefix] = existsSync(localNx)
    ? [localNx, []]
    : ['npx', ['--no-install', 'nx']]
  const output = execFileSync(command, prefix.concat(args), {
    cwd,
    encoding: 'utf8',
    env: Object.assign({}, process.env, { NX_DAEMON: 'false' }),
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  return parseProjectList(output)
}

// nx prints one project per line, but a JSON array when asked for --json or
// when it detects it is run by an AI agent (nx 22). Accept both.
function parseProjectList(output) {
  const text = output.trim()
  if (text.startsWith('[')) {
    try {
      const list = JSON.parse(text)
      if (Array.isArray(list)) return list.map(String)
    } catch (error) {
      // Not JSON after all: fall through to one project per line.
    }
  }
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
}

function escapeRegExp(text) {
  return text.replace(/[.+^${}()|[\]\\]/g, '\\$&')
}

// A small glob: `**/` is any number of directories, `**` anything, `*`
// anything but `/`, `?` one character but `/`. Patterns match the whole path
// from the repository root, so `package.json` is only the root one and
// `**/*.md` is any Markdown file.
function globToRegExp(pattern) {
  let source = ''
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i]
    if (char === '*' && pattern[i + 1] === '*') {
      if (pattern[i + 2] === '/') {
        source += '(?:.*/)?'
        i += 2
      } else {
        source += '.*'
        i += 1
      }
    } else if (char === '*') {
      source += '[^/]*'
    } else if (char === '?') {
      source += '[^/]'
    } else {
      source += escapeRegExp(char)
    }
  }
  return new RegExp(`^${source}$`)
}

// The project directory a path sits in (`apps/shop` for apps/shop/src/a.ts),
// or null when it is not inside one of projectDirs.
function projectDirOf(file, projectDirs) {
  const dir = projectDirs
    .map((root) => root.replace(/\/+$/, ''))
    .find((root) => file.startsWith(`${root}/`))
  if (!dir) return null
  const name = file.slice(dir.length + 1).split('/')[0]
  return name && file.length > dir.length + 1 + name.length
    ? `${dir}/${name}`
    : null
}

// Drops the changed files that must not decide a build on their own: those
// matching ignoreFiles, and, with ignoreDeletedProjects, those of a project
// whose whole directory is gone at head. nx owns no project for such files,
// so it marks every project as affected. dirExists(dir) answers for head.
function filterChangedFiles(files, options, dirExists) {
  const patterns = (options.ignoreFiles || []).map(globToRegExp)
  const projectDirs = options.projectDirs || ['apps', 'libs']
  const kept = []
  const ignored = []
  const deleted = []
  for (const file of files) {
    if (patterns.some((pattern) => pattern.test(file))) {
      ignored.push(file)
      continue
    }
    const dir = options.ignoreDeletedProjects && projectDirOf(file, projectDirs)
    if (dir && !dirExists(dir)) {
      deleted.push(file)
      continue
    }
    kept.push(file)
  }
  return { kept, ignored, deleted }
}

function dirExistsAt(head, cwd) {
  return (dir) => {
    try {
      execFileSync('git', ['cat-file', '-e', `${head}:${dir}`], {
        cwd,
        stdio: ['ignore', 'ignore', 'ignore'],
      })
      return true
    } catch (error) {
      return false
    }
  }
}

// True when a commit message between base and head contains the marker, e.g.
// "[deploy all]" in a squash-merged pull request's title.
function commitsMention(base, head, marker, cwd) {
  if (!marker) return false
  const messages = execFileSync(
    'git',
    ['log', '--format=%B', `${base}..${head}`],
    { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  )
  return messages.toLowerCase().includes(marker.toLowerCase())
}

// True when two commits hold exactly the same files. A new commit whose base
// has the same content cannot be "unaffected": the base is not what the site
// last deployed. Netlify does this when the build cache is gone: it sets
// CACHED_COMMIT_REF to the second parent of a merge commit (the merged
// branch's tip), whose tree is identical to the merge.
function sameContent(base, head, cwd) {
  const tree = (ref) =>
    execFileSync('git', ['rev-parse', `${ref}^{tree}`], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim()
  return tree(base) === tree(head)
}

function getJson(url, token, timeoutMs) {
  return new Promise((resolve, reject) => {
    const client = url.startsWith('http://') ? http : https
    const request = client.get(
      url,
      { headers: { Authorization: `Bearer ${token}` }, timeout: timeoutMs },
      (response) => {
        let body = ''
        response.setEncoding('utf8')
        response.on('data', (chunk) => (body += chunk))
        response.on('end', () => {
          if (response.statusCode !== 200) {
            reject(new Error(`HTTP ${response.statusCode}`))
            return
          }
          try {
            resolve(JSON.parse(body))
          } catch (error) {
            reject(error)
          }
        })
      },
    )
    request.on('timeout', () => request.destroy(new Error('timed out')))
    request.on('error', reject)
  })
}

// The commit of the deploy the site is serving now. On a production build it
// is the right base: CACHED_COMMIT_REF only tracks the last build that saved a
// cache, and a cancelled build saves none, so after a few skipped builds it
// stops pointing at what is live. Resolves null when it cannot be read; the
// caller then falls back to CACHED_COMMIT_REF.
async function publishedCommit(env, constants, timeoutMs = 10000) {
  const siteId = constants.SITE_ID || env.SITE_ID
  const token = constants.NETLIFY_API_TOKEN
  if (env.CONTEXT !== 'production' || !siteId || !token) return null
  const host = constants.NETLIFY_API_HOST || 'api.netlify.com'
  const origin = /^https?:\/\//.test(host) ? host : `https://${host}`
  try {
    const site = await getJson(
      `${origin}/api/v1/sites/${siteId}`,
      token,
      timeoutMs,
    )
    const deploy = site && site.published_deploy
    return (deploy && deploy.commit_ref) || null
  } catch (error) {
    return null
  }
}

function nxProjects(cwd) {
  return runNx(['show', 'projects'], cwd)
}

function nxAffectedProjects(base, head, cwd) {
  return runNx(
    ['show', 'projects', '--affected', `--base=${base}`, `--head=${head}`],
    cwd,
  )
}

// The projects nx reports as affected by exactly these files.
function nxAffectedByFiles(files, cwd) {
  if (files.length === 0) return []
  return runNx(
    ['show', 'projects', '--affected', `--files=${files.join(',')}`],
    cwd,
  )
}

module.exports = {
  BUILD,
  SKIP,
  getDeployRange,
  parseList,
  decideFromChangedFiles,
  changedFiles,
  resolveProjectName,
  decideFromNx,
  sameContent,
  publishedCommit,
  nxProjects,
  nxAffectedProjects,
  nxAffectedByFiles,
  parseProjectList,
  globToRegExp,
  filterChangedFiles,
  dirExistsAt,
  commitsMention,
}
