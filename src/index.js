const {
  SKIP,
  getDeployRange,
  resolveProjectName,
  decideFromNx,
  sameContent,
  publishedDeploy,
  envChangedSince,
  nxProjects,
  nxAffectedProjects,
  nxAffectedByFiles,
  changedFiles,
  removedProjectRoots,
  withoutRemovedProjects,
} = require('./affected')

// Which projects to compare against: nx's own diff of base..head, or, when the
// range removes a project, nx on the changed files outside the removed
// project's directory. Without that, nx owns no project for the deleted files
// and marks every project affected.
function affectedProjects(range, inputs, cwd) {
  const roots =
    inputs.ignoreDeletedProjects === false
      ? []
      : removedProjectRoots(range.base, range.head, cwd)
  if (roots.length === 0) return nxAffectedProjects(range.base, range.head, cwd)

  const files = changedFiles(range.base, range.head, cwd)
  const kept = withoutRemovedProjects(files, roots)
  console.log(
    `nx-skip-build: removed ${roots.join(', ')}; ${
      files.length - kept.length
    } of ${files.length} changed files are theirs, the other ${
      kept.length
    } decide`,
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
    const deploy = await publishedDeploy(process.env, constants)
    const published = deploy && deploy.commit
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

    // A variable changed in the Netlify UI is not in the git diff, so the
    // redeploy that ships it would otherwise be cancelled.
    if (deploy) {
      const changed = await envChangedSince(deploy, constants)
      if (changed === null) {
        console.log(
          'nx-skip-build: could not read the environment variables, deciding from git alone',
        )
      } else if (changed.length > 0) {
        console.log(
          `nx-skip-build: building ${projectName}, environment variables changed since the published deploy: ${changed.join(
            ', ',
          )}`,
        )
        return
      }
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
