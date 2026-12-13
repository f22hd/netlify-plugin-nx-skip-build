const {
  SKIP,
  getDeployRange,
  resolveProjectName,
  decideFromNx,
  sameContent,
  publishedCommit,
  nxProjects,
  nxAffectedProjects,
  nxAffectedByFiles,
  changedFiles,
  filterChangedFiles,
  dirExistsAt,
  commitsMention,
} = require('./affected')

const DEFAULT_DEPLOY_ALL_MARKER = '[deploy all]'

// Which projects to compare against: nx's own diff of base..head, or, when
// ignoreFiles or ignoreDeletedProjects is set, nx on the files left after the
// ignored ones are dropped.
function affectedProjects(range, inputs, cwd) {
  const filtering =
    (inputs.ignoreFiles && inputs.ignoreFiles.length > 0) ||
    inputs.ignoreDeletedProjects
  if (!filtering) return nxAffectedProjects(range.base, range.head, cwd)

  const files = changedFiles(range.base, range.head, cwd)
  const { kept, ignored, deleted } = filterChangedFiles(
    files,
    inputs,
    dirExistsAt(range.head, cwd),
  )
  console.log(
    `nx-skip-build: ${files.length} changed files; ${ignored.length} match ignoreFiles, ${deleted.length} belong to deleted projects, ${kept.length} decide`,
  )
  return nxAffectedByFiles(kept, cwd)
}

module.exports = {
  onPreBuild: async ({ utils, constants, inputs = {} }) => {
    const { name: projectName, source } = resolveProjectName(
      process.env,
      constants,
    )
    console.log(`nx-skip-build: project ${projectName} (from ${source})`)

    // On production builds compare against the deploy the site serves now;
    // elsewhere, or when the API cannot be read, against CACHED_COMMIT_REF.
    const published = await publishedCommit(process.env, constants)
    const env = published
      ? Object.assign({}, process.env, { CACHED_COMMIT_REF: published })
      : process.env
    console.log(
      `nx-skip-build: base is ${
        published ? 'the published deploy' : 'CACHED_COMMIT_REF'
      } (${env.CACHED_COMMIT_REF || 'none'})`,
    )
    const range = getDeployRange(env)
    if (range.decision) {
      console.log(`nx-skip-build: building ${projectName}, ${range.reason}`)
      return
    }

    let known
    let affected
    try {
      if (sameContent(range.base, range.head, process.cwd())) {
        console.log(
          `nx-skip-build: building ${projectName}, ${range.base} has the same files as ${range.head}, so it is not the commit this site last deployed`,
        )
        return
      }
      const marker =
        inputs.deployAllMarker === undefined
          ? DEFAULT_DEPLOY_ALL_MARKER
          : inputs.deployAllMarker
      if (commitsMention(range.base, range.head, marker, process.cwd())) {
        console.log(
          `nx-skip-build: building ${projectName}, a commit message contains ${marker}`,
        )
        return
      }
      known = nxProjects(process.cwd())
      affected = affectedProjects(range, inputs, process.cwd())
    } catch (error) {
      // Fail open: an nx or git error must never drop a deploy.
      console.warn(
        `nx-skip-build: building ${projectName}, could not compute affected projects: ${
          error ? error.message : 'Unknown error'
        }`,
      )
      return
    }

    console.log(
      `nx-skip-build: affected between ${range.base} and ${range.head}: ${
        affected.join(', ') || '(none)'
      }`,
    )
    const { decision, reason } = decideFromNx(projectName, affected, known)
    if (decision === SKIP) {
      utils.build.cancelBuild(`Build was cancelled because ${reason}`)
      return
    }
    console.log(`nx-skip-build: building, ${reason}`)
  },
}
