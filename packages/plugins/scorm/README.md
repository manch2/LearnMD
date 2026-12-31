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
- The score (average of each quiz's best attempt) is sent only when the course is
  complete, so a partial average never appears as the grade.
- SCORM 2004 always exits with `suspend`, also on completion. An LMS only gives the
  data back after `suspend`: with `normal`, Moodle 5.3 opened the review of a finished
  course empty and overwrote its total time. Not tested on SAP.
- An LMS may open a failed course in review mode (Moodle does); to try again the
  learner starts a new attempt. The learner is told through `app:notify` that a
  review visit is not recorded.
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

const { packages } = await exportScorm({
  projectRoot: '.',
  courseIds: ['sql', 'git'],
  version: '1.2',
  outDir: 'scorm',
});
// packages: [{ courseIds, file, files, bytes, warnings }]
```

| Option | Meaning |
| --- | --- |
| `courseIds` | Courses to export (`courseId` for a single one) |
| `combined` | One zip with one SCO per course, in the given order. Default: one zip per course |
| `outDir`, `outFile` | Where to write. `outFile` only when there is one package. Default: the project folder |
| `title` | Title of the package, when there is only one |
| `distDir` | Package an existing build of one course instead of building |

Every package needs a hash router and `ScormPlugin` in `learnmd.config.ts`. It contains
`imsmanifest.xml` at the root. With `combined`, each course is a folder with its own build,
and the LMS tracks each one separately.

### Only the chosen courses

Vite resolves `import.meta.glob` when building, so each course is built from a temporary copy
of the project that holds only its folder:

- The copy is made next to the project (so `../` paths in `vite.config` still work), or in
  the system temp folder if that is not writable. It is removed afterwards. `node_modules`
  is linked package by package; nothing is written in the project.
- `pages/**/*.md(x)` and `home.md(x)` are replaced by empty files.
- `public/` is copied except download folders (`descargas`, `downloads`, `documento`) and
  `.zip`/`.docx` files that the course does not mention. Other public assets cannot be
  attributed to a course reliably, so they are all included.
- The build is then searched for text of the other courses and of the site pages. If any
  is found the export fails. Text that also appears in the site's own code (`src/`, files in
  the project root) stays and is listed in `warnings`.

The check compares plain sentences of 30 characters or more. It does not look inside images
or other binary files. Text written directly in components is site code, not a page, and
stays in the bundle. A site that imports a file of another course statically cannot be
exported without that course.

The builds run with the project's own Vite (`--base ./`, `VITE_LEARNMD_ROUTER=hash`,
`VITE_LEARNMD_COURSE=<courseId>`).

### One course inside the LMS

The learner should see only the packaged course. `LearnMDRouter` and the layouts of
`@learnmd/default-theme` read `import.meta.env.VITE_LEARNMD_COURSE`: they hide the site
navigation and send every other route to the course. Links that a site's own `App.tsx`
renders (banners, footers) are not hidden by the theme; check the same variable there.

The launch file is `scorm-launch.html`, which redirects to `index.html#/courses/<id>`:
LMSs differ in how they treat `#` in a manifest URL or in launch parameters.

The package does not include the ADL XSD files; some conformance validators ask for them.
