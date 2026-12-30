# 📟 @learnmd/cli

The command-line tool for scaffolding and managing LearnMD projects. It streamlines the creation of multi-course workspaces and individual lessons.

## 🚀 Commands

### `learnmd create [name]`
Scaffolds a new LearnMD project with MDX and Vite pre-configured.

### `learnmd add course <name>`
Adds a new course project/module to the workspace.

### `learnmd add lesson <title>`
Generates a new `.mdx` lesson file with standard frontmatter in the current project.

### `learnmd dev`
Starts the development server for the current course.

### `learnmd build`
Compiles the course for production.

### Planned authoring (resumable by any agent)
Plan a whole course first, then write it one lesson at a time. The plan lives in `learnmd.json` under `plan`.
- `learnmd plan <course> --file <plan.json>`: create or update the plan (`-` reads stdin, `--force` allows overwriting written lessons, `--overview` creates `overview.mdx` if there is none). Besides `objective`, `audience`, `decisions`, `glossary` and `lessons`, the plan takes `languages` (`["es"]`), `lessonWords` (`{ "min": 300, "max": 600 }`) and `lessonOutline` (required headings, in order).
- `learnmd status [course]`: progress per course.
- `learnmd next <course> [--lesson <slug>]`: the context needed to write the next lesson. Output is kept under `--max-chars` (default 8000) by shortening the oldest lessons; direct dependencies and the latest ones stay complete. `--lesson-context <slug>` prints the full notes of one lesson.
- `learnmd start <course> <lesson>`: mark it as draft.
- `learnmd validate [course...] [--lesson <slug>] [--check-links]`: deterministic checks; exit code 1 on errors. Warns outside `lessonWords` (prose only: no frontmatter, code, quizzes or link lists) and about missing `lessonOutline` parts. `--check-links` requests external links: 404, 410 and DNS failures are errors; 401, 403, 429, 5xx and timeouts are warnings. The full MDX check uses the project's `@mdx-js/rollup`; without it only tags and braces are checked.
- `learnmd done <course> <lesson> --summary "..." [--fact "..."] [--term name=definition] [--decision "..."]`: validate and mark ready, then print what was stored. A term with `=definition` also joins the glossary; an existing definition is kept and reported.

### `learnmd sync <course>`
Refresh the `lessons` array from the files, keeping the planned or existing order.

### `learnmd export scorm <course...>`
Package the selected courses as SCORM. Requires `@learnmd/plugin-scorm`. Only what you select is exported.
- Name one or several courses, or pass `--all`. With neither, a terminal shows a list to choose from; with `--json`, `--non-interactive` or no terminal it is an error that lists the courses.
- One zip per course in `--out-dir` (default `scorm/`). `--combined` makes one package with a unit per course.
- `--out <file.zip>` and `--title` work with a single package (one course, or `--combined`).
- The selected courses are validated first: errors stop the export (`--force` continues) and lessons that are not ready are reported.
- `--scorm-version 1.2|2004` (default 1.2), `--dist <dir>` to package an existing build.

All planning commands and `export` accept `--json`.

## 🏗️ Scaffolding Logic

The CLI generates a optimized Vite project that uses `import.meta.glob` to automatically discover and compile MDX lessons, ensuring zero-config content management.
