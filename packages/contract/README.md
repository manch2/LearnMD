# @learnmd/contract

The HTTP contract between a LearnMD site and an external backend.

LearnMD ships only the client side. A connector plugin in the browser talks to a backend that
your organization builds, in any language. This package contains:

| File | Content |
|---|---|
| `openapi.yaml` | The normative description, OpenAPI 3.1. Use it to generate server stubs or clients. |
| `@learnmd/contract` | TypeScript types, route helpers and `mergeProgress` |
| `@learnmd/contract/conformance` | A suite that checks a running backend |

Signed badges are not part of this version; the `badges` capability is reserved.

## Versioning

The contract version is `0.1`. While the major version is `0`, **the minor version must
match**: a client built for `0.1` works only with a backend that announces `0.1`. The contract
version is independent of the npm package version.

## Implementing a backend

1. Serve `GET /.well-known/learnmd.json` with `contract`, `name` and `capabilities`.
2. Implement only the capabilities you announce: `session`, `access`, `progress`, `events`,
   `attempts`. The others may answer 404.
3. Follow these rules (the full text is in `openapi.yaml`):
   - Discovery, session, logout and access work without a session. Everything else answers
     401 `unauthenticated`.
   - Reject any `POST` or `PUT` whose `X-LearnMD-Contract` header is missing or empty with
     400 `missing-contract-header`, before checking the session, and do not apply it. Any
     non-empty value is accepted in 0.1.
   - A user without access to a course gets 403 `forbidden` on its progress and attempts.
     Events are never rejected for that reason.
   - You may answer 429 (rate limit) or 413 (body too large), with the same error body.
   - Every error body is `{ "error": { "code", "message" } }`.
   - Scope all data to the signed-in user.
   - Compare the progress revision and write atomically (a transaction or a conditional
     update).
   - Make events and attempts idempotent by id (a unique key on user and id).
   - For a cross-origin site, allow that specific origin with credentials and `Vary: Origin`,
     never `*`, also on error responses.
   - Redirect `returnTo` only to allowed origins.

## Running the conformance suite

Point it at a test environment: it writes data.

```ts
import { runConformance } from '@learnmd/contract/conformance';

const report = await runConformance({
  baseUrl: 'http://localhost:3000/api',
  // Headers of a signed-in test user. `a` and `b` are different users.
  authenticate: async (user) => ({ cookie: await signInTestUser(user) }),
  resources: {
    restricted: { kind: 'course', path: '/courses/private' },
    quiz: { courseId: 'exam', lessonSlug: 'final', quizId: 'q1', max: 3 },
    allowedOrigin: 'http://localhost:5173',
    disallowedOrigin: 'https://not-allowed.example',
  },
});

for (const check of report.checks.filter((c) => c.status === 'failed')) {
  console.log(check.id, check.title, check.detail);
}
process.exitCode = report.failed ? 1 : 0;
```

The function does not throw when a check fails. It returns
`{ contract, passed, failed, skipped, checks }`, and each check has `id`, `capability`,
`title`, `status` and `detail`.

Requirements and behavior:

- `authenticate` should create a new session on each call, because the last checks sign user
  `a` out.
- Only announced capabilities are tested. Checks that need a resource you did not give are
  skipped.
- `only` limits the run to check ids or capability names.
- Course, quiz, event and attempt ids are unique per run, so your backend must accept courses
  and quizzes it does not know. Data is not cleaned up.
- `resources.quiz` is exhausted for users `a` and `b`. Reset its attempts before the next
  run, or `attempts.limit` and `attempts.concurrent-last` are skipped.
- The 403 rule for forbidden courses, and the 429 and 413 answers, are not tested.
- CORS checks send an `Origin` header. Run the suite in Node: browsers do not allow setting it.
- The `returnTo` check sends several disallowed values, but it only sees the first redirect
  from `loginUrl`. It cannot prove what happens after the identity provider returns; test
  that redirect with a real sign-in.
