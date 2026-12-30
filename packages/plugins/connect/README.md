# @learnmd/plugin-connect

Connects a LearnMD site to a backend that implements the
[LearnMD backend contract](../../contract/openapi.yaml) (version 0.1). The plugin is
only the client: no server logic, identity provider SDKs or secrets.

## Configuration

```ts
import { ConnectPlugin } from '@learnmd/plugin-connect';

export default defineConfig({
  plugins: [
    new ConnectPlugin({
      baseUrl: 'https://cursos.empresa.com/api',
      guards: [{ match: '/courses/onboarding/*', require: 'session' }],
    }),
  ],
});
```

| Option | Default | Meaning |
|---|---|---|
| `baseUrl` | required | Root of the contract, including `/.well-known/learnmd.json` |
| `guards` | none | Route rules. `require: 'session'` or `'access'` (asks `GET /access`) |
| `progress`, `events`, `attempts` | what the backend announces | `false` turns a feature off |
| `timeoutMs` | 8000 | Limit per request, and for a guard waiting on discovery |
| `notifications` | `true` | Emit `HOOKS.NOTIFY` messages (English and Spanish) |
| `fetch` | global `fetch` | Replacement, mainly for tests |

In `match`, `*` is one path segment and `**` any depth. A trailing `/*` covers the path
itself and everything below it. When several rules match, all of them must pass.

The backend must allow the site's origin in CORS with credentials and the
`X-LearnMD-Contract` header, and its cookie must be sent on those requests.

## Behaviour

- **Discovery first.** Only announced capabilities are used. With an incompatible
  contract version, remote features are turned off and the user is told once.
- **Offline first.** Reads and writes always work in the browser. Progress is read,
  merged with `mergeProgress` and only then written; conflicts are retried three times.
  A course is synchronized on load and sign-in if this browser has it, and otherwise the
  first time it is opened.
- **Outbox.** Events and attempts are kept in storage (at most 500, oldest dropped) and
  sent in order. They are kept on network errors, 401, 408, 429 and 5xx, and dropped on
  other 4xx. Failures are retried with a growing delay and when the browser comes back online.
- **Outages.** A signed-in user with something unsent is told once that progress is kept in
  the browser, and again when it has all arrived, even if the page was reloaded meanwhile.
  Anonymous visitors are not told.
- **Course completion.** The `course.completed` event id is built from the course and the
  completion day, so two devices reporting it are stored once per user.
- **Attempts.** Before a quiz the backend is asked how many are left, minus those still
  queued. If it cannot be reached, the last known number applies; if none is known, the
  quiz is allowed and the attempt queued.
- **Guards.** No matching rule means allowed. If the backend cannot be reached, protected
  routes are denied as `unavailable`. Decisions are cached for 30 seconds.
  `HOOKS.ACCESS_CHANGED` is emitted only when answers may differ: the session or user
  changed, or a route was denied as unavailable and the backend is back.
- **Screens.** `HOOKS.DATA_CHANGED` is emitted when stored data is replaced from outside the
  page: a pull that changed something, sign in, sign out or a change of user.
- **Header.** Sign in, user name and sign out in the `header:actions` slot. The session's
  name and email fill the local profile only where it is empty.

## Several users in one browser

- Progress made **before anyone signs in** is merged into the **first user who signs in**
  and stops being anonymous. This also applies after a sign out: what is done while
  signed out goes to whoever signs in next.
- **The exception** is what an already open page reports by itself. From a sign out (in any
  tab) until the page is reloaded or somebody signs in, `course.started` and
  `lesson.started` without a user are not queued: they usually come from screens of the
  previous user rendering again. Completions, quiz results and attempts are deliberate, so
  they are kept for the next user. Entries still without a user at sign out are discarded.
- The usual storage keys hold the current user's data. Another user's data and queue are
  parked under their id and restored when they return. This separates users; it does not
  hide data from someone with access to the browser.
- When a session expires the data stays in place, so work done before signing in again
  belongs to that user. If somebody else signs in instead, it is parked with the previous user.
- Signing out needs the backend: if the request fails, the user stays signed in.
- Only `progress:*` and `userProfile` are separated, not other keys written by plugins.

## Limitations

- **Guards hide content; they do not protect it.** Anything published with a static site
  can be downloaded. Serve restricted files from a server that checks the session.
- Quiz scores are reported by the browser and can be forged.
- Only course progress is synchronized. Global score, streak and achievements are local.
- Merging never removes progress, so resetting a course locally is undone by the next sync.

### Known limit: a course finished in parts while offline

If two devices complete different lessons offline and neither has the course open when it reconnects, every lesson reaches the backend but the course is not marked as completed until the person opens it again. The connector does not know which lessons make up the course, and guessing from the count could mark an unfinished course as completed.
