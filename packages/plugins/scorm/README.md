# @learnmd/plugin-scorm

Runs a LearnMD course inside an LMS (SAP SuccessFactors Learning, Moodle, ...) through
SCORM 1.2 or 2004, so the LMS records who took it and whether they finished.

## Runtime

```ts
import { ScormPlugin } from '@learnmd/plugin-scorm';

export default defineConfig({
  plugins: [new ScormPlugin({ completion: 'passed', passingScore: 80 })],
});
```

| Option | Default | Meaning |
| --- | --- | --- |
| `courseId` | the launched course | Course reported to the LMS |
| `completion` | `'all-lessons'` | `'passed'` also reports passed or failed from the quiz average |
| `passingScore` | `70` | Percentage. If set, passed/failed is reported in both modes |

Without an LMS API the plugin does nothing.

Inside an LMS:

- The LMS holds the progress (`suspend_data`). The configured storage is replaced.
  Other data is cached in `localStorage`, separately for each learner and course.
- A completed or passed status is never lowered, and no score is sent without a quiz.
- Failed quiz attempts are recorded through the `after:quiz:submit` hook.
- Relaunching an unfinished course opens the bookmarked lesson.
- SCORM 2004 always exits with `suspend`, so a finished course can still be reviewed
  with its data.
- An LMS may open a failed course in review mode (Moodle does); to try again the
  learner starts a new attempt.
- In review and browse modes nothing is written to the LMS.
- Leaving the page always ends the session; a page restored from the back/forward
  cache is reloaded.
- If the LMS is found but the session cannot start, progress stays in memory only and
  the learner is warned through the `app:notify` hook.
- SCORM 1.2 allows 4096 characters of `suspend_data`. If progress does not fit,
  per-lesson quiz results are dropped first, then some lessons. Course completion is
  kept, and a warning is printed.

## Packager (Node)

```ts
import { exportScorm } from '@learnmd/plugin-scorm/packager';

const { file, warnings } = await exportScorm({
  projectRoot: '.',
  courseId: 'my-course',
  version: '1.2',
});
```

It builds the project with its own Vite (`--base ./`, `VITE_LEARNMD_ROUTER=hash`,
`VITE_LEARNMD_COURSE=<courseId>`) and
writes a zip with `imsmanifest.xml`. Pass `distDir` to package an existing build.
The course needs a hash router, and `ScormPlugin` in `learnmd.config.ts`.

### One course inside the LMS

The learner should see only the packaged course. `LearnMDRouter` and the layouts of
`@learnmd/default-theme` read `import.meta.env.VITE_LEARNMD_COURSE`: they hide the site
navigation and send every other route to the course. Links that a site's own `App.tsx`
renders (banners, footers) are not hidden by the theme; check the same variable there.

The packager only sets the variable; it does not change the site. The content of the other
courses stays in the bundle (the packager warns about it), so do not rely on this to keep
a course private.

The launch file is `scorm-launch.html`, which redirects to `index.html#/courses/<id>`:
LMSs differ in how they treat `#` in a manifest URL or in launch parameters.

The package does not include the ADL XSD files; some conformance validators ask for them.
