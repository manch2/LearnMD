/** Text of a new project: the home page, the sample course and the agent guide. */

export const TEMPLATE_LANGUAGES = ['en', 'es'] as const;
export type TemplateLanguage = (typeof TEMPLATE_LANGUAGES)[number];

interface Lesson {
  slug: string;
  title: string;
  objective: string;
}

interface Content {
  siteTitle: string;
  siteDescription: string;
  home: string;
  courseTitle: string;
  courseDescription: string;
  objective: string;
  audience: string;
  estimatedTime: string;
  overview: string;
  written: Lesson & { summary: string; body: string };
  planned: Lesson;
}

const quiz = (question: string, right: string, wrong: string, explanation: string) => `<Quiz
  id="cycle"
  questions={[
    {
      id: 'q1',
      type: 'multiple-choice',
      question: '${question}',
      options: [
        { id: 'a', label: '${right}' },
        { id: 'b', label: '${wrong}' },
      ],
      correctAnswer: 'a',
      explanation: '${explanation}',
    },
  ]}
/>`;

const CONTENT: Record<TemplateLanguage, Content> = {
  en: {
    siteTitle: 'LearnMD Course',
    siteDescription: 'An interactive course built with LearnMD',
    home: `# Welcome

This site is built from plain Markdown files. Open the sample course below to see how a lesson looks, then change it or plan your own.`,
    courseTitle: 'Sample course',
    courseDescription: 'How a LearnMD course is planned and written',
    objective: 'Write a course one lesson at a time',
    audience: 'Authors and AI agents who are new to LearnMD',
    estimatedTime: '20 minutes',
    overview: `This short course shows the authoring cycle. The first lesson is written; the second one is planned and waiting for you or your agent.`,
    written: {
      slug: 'how-learnmd-works',
      title: 'How LearnMD works',
      objective: 'Explain the plan, write, validate and done cycle',
      summary: 'A course is planned first and written one lesson at a time with next, validate and done.',
      body: `## Plan first, write later

A course starts as a plan: a list of lessons with their goals, stored in the file learnmd.json of the course. The plan exists before any lesson does, so the whole course is visible from the first day and nobody has to remember what comes next.

## One lesson at a time

Run the next command to get what is needed to write the following lesson: its goal, the terms already agreed and what earlier lessons taught. Write the Markdown file it names, then run validate to check it.

<Callout type="tip">
When the checks pass, the done command records a summary. That summary is what lets another person, or another AI agent, continue the course without reading every file again.
</Callout>

${quiz('What should exist before the first lesson is written?', 'A plan of the course', 'All the quizzes', 'The plan lists every lesson and its goal.')}`,
    },
    planned: {
      slug: 'your-first-lesson',
      title: 'Your first lesson',
      objective: 'Write a lesson of your own using the cycle',
    },
  },
  es: {
    siteTitle: 'Curso LearnMD',
    siteDescription: 'Un curso interactivo creado con LearnMD',
    home: `# Bienvenido

Este sitio se construye a partir de archivos Markdown. Abre el curso de ejemplo para ver cómo es una lección; después cámbialo o planea el tuyo.`,
    courseTitle: 'Curso de ejemplo',
    courseDescription: 'Cómo se planea y se escribe un curso en LearnMD',
    objective: 'Escribir un curso lección por lección',
    audience: 'Autores y agentes de IA que empiezan con LearnMD',
    estimatedTime: '20 minutos',
    overview: `Este curso corto muestra el ciclo de escritura. La primera lección está escrita; la segunda está planeada y te espera a ti o a tu agente.`,
    written: {
      slug: 'como-funciona-learnmd',
      title: 'Cómo funciona LearnMD',
      objective: 'Explicar el ciclo de planear, escribir, validar y terminar',
      summary: 'Un curso se planea primero y se escribe lección por lección con next, validate y done.',
      body: `## Primero el plan, después el texto

Un curso empieza como un plan: una lista de lecciones con sus objetivos, guardada en el archivo learnmd.json del curso. El plan existe antes que cualquier lección, así que todo el curso se ve desde el primer día y nadie tiene que recordar qué sigue.

## Una lección a la vez

Ejecuta el comando next para recibir lo necesario para escribir la siguiente lección: su objetivo, los términos acordados y lo que enseñaron las anteriores. Escribe el archivo Markdown que indica y revísalo con validate.

<Callout type="tip">
Cuando las revisiones pasan, el comando done guarda un resumen. Ese resumen permite que otra persona, u otro agente de IA, continúe el curso sin volver a leer todos los archivos.
</Callout>

${quiz('¿Qué debe existir antes de escribir la primera lección?', 'El plan del curso', 'Todos los cuestionarios', 'El plan lista cada lección y su objetivo.')}`,
    },
    planned: {
      slug: 'tu-primera-leccion',
      title: 'Tu primera lección',
      objective: 'Escribir una lección propia siguiendo el ciclo',
    },
  },
};

export const SAMPLE_COURSE = 'demo-course';

/** Files of the home page and sample course, by path inside the project. */
export function sampleFiles(language: TemplateLanguage): Record<string, string> {
  const content = CONTENT[language];
  const { written, planned } = content;
  const course = `courses/${SAMPLE_COURSE}`;
  const page = (title: string, body: string, extra = '') => `---\ntitle: '${title}'\n${extra}---\n\n${body}\n`;

  const config = {
    title: { [language]: content.courseTitle },
    description: { [language]: content.courseDescription },
    version: '1.0.0',
    difficulty: 'beginner',
    estimatedTime: content.estimatedTime,
    lessons: [written.slug],
    plan: {
      version: 1,
      objective: content.objective,
      audience: content.audience,
      languages: [language],
      lessonWords: { min: 100, max: 500 },
      decisions: [],
      glossary: {},
      lessons: [
        { slug: written.slug, title: written.title, objective: written.objective, status: 'ready', summary: written.summary },
        { slug: planned.slug, title: planned.title, objective: planned.objective, status: 'planned', dependsOn: [written.slug] },
      ],
    },
  };

  return {
    'home.mdx': page(content.siteTitle, content.home),
    [`${course}/learnmd.json`]: `${JSON.stringify(config, null, 2)}\n`,
    [`${course}/overview.mdx`]: page(content.courseTitle, content.overview),
    [`${course}/lessons/${written.slug}.mdx`]: page(
      written.title,
      written.body,
      `description: '${written.objective}'\nduration: '${content.estimatedTime.replace('20', '10')}'\n`
    ),
  };
}

export const siteText = (language: TemplateLanguage) => ({
  title: CONTENT[language].siteTitle,
  description: CONTENT[language].siteDescription,
});

export function agentsGuide(language: TemplateLanguage): string {
  return `# Guide for AI agents

This is a LearnMD site. Courses live in \`courses/<course>/\`: \`learnmd.json\` (metadata and plan),
\`overview.mdx\` and \`lessons/<slug>.mdx\`. Content language: ${language}. No history is needed: the plan is the memory.

## Writing cycle, one lesson at a time

1. \`npx learnmd status\`: progress per course.
2. \`npx learnmd next <course> --json\`: goal, decisions, glossary, earlier summaries, target file and syntax.
3. Write only that file. Do not read other lessons unless \`next\` is not enough.
4. \`npx learnmd validate <course> --lesson <slug>\`: fix every error, then the warnings.
5. \`npx learnmd done <course> <slug> --summary "..." --fact "..." --term "name=definition"\`.
   The summary and facts are all later agents will know, so state them concretely.

Repeat while there is time or budget. Stopping after any lesson is fine.

## Planning a new course

Plan it completely before writing: create \`plan.json\` and run
\`npx learnmd plan <course> --file plan.json --overview\`.

\`\`\`json
{ "title": "...", "objective": "...", "audience": "...", "languages": ["${language}"],
  "lessons": [{ "slug": "first-topic", "title": "...", "objective": "...", "dependsOn": [] }] }
\`\`\`

Before publishing: \`npm run validate\` and \`npm run build\`.
`;
}
