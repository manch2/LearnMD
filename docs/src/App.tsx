/// <reference types="vite/client" />
import { LearnMDProvider } from '@learnmd/core';
import { CatalogViewer, CourseViewer, ProfileViewer, MainLayout, Header, ContentPage, GuardedPage, LearnMDRouter, defaultMDXComponents } from '@learnmd/default-theme';
import { Routes, Route } from 'react-router-dom';
import { MDXProvider } from '@mdx-js/react';
import config from '../learnmd.config';

const components = defaultMDXComponents;

// Glob all markdown files dynamically across all courses
const lessonModules = import.meta.glob('../courses/*/lessons/*.mdx', { eager: true });
const allLessons = Object.entries(lessonModules).map(([path, mod]) => {
  const parts = path.split('/');
  const courseSlug = parts[2];
  const lessonSlug = parts[4].replace('.mdx', '');
  return {
    courseSlug,
    slug: lessonSlug,
    Component: (mod as any).default as React.ComponentType,
    frontmatter: (mod as any).frontmatter || {}
  };
});

// Load Course Configurations (learnmd.json)
const courseConfigsRaw = import.meta.glob('../courses/*/learnmd.json', { eager: true });
const coursesConfig = Object.entries(courseConfigsRaw).reduce((acc, [path, mod]) => {
  const courseSlug = path.split('/')[2];
  acc[courseSlug] = { id: courseSlug, ...(mod as any).default || mod };
  return acc;
}, {} as Record<string, any>);

// Load course overviews (overview.mdx), keyed by course
const overviewModules = import.meta.glob('../courses/*/overview.mdx', { eager: true });
const overviews = Object.fromEntries(
  Object.entries(overviewModules).map(([path, mod]) => [path.split('/')[2], (mod as any).default])
) as Record<string, React.ComponentType>;

// Optional: Load Home Page MDX
const homeModule = import.meta.glob('../home.mdx', { eager: true });
const HomeComponent = Object.values(homeModule)[0] ? (Object.values(homeModule)[0] as any).default : undefined;

// Load Custom Pages dynamically
const pageModules = import.meta.glob('../pages/*.mdx', { eager: true });

function App() {
  return (
    <LearnMDProvider config={config}>
      <MDXProvider components={components}>
        <LearnMDRouter basename={import.meta.env.BASE_URL}>
          <Routes>
            <Route path="/" element={<CatalogViewer courses={allLessons} coursesConfig={coursesConfig} HomeComponent={HomeComponent} />} />
            <Route path="/profile" element={
              <MainLayout title="Profile">
                <Header title="User Profile" />
                <ProfileViewer courses={allLessons} coursesConfig={coursesConfig} />
              </MainLayout>
            } />
            <Route path="/courses/:courseId/*" element={<CourseViewer allLessons={allLessons} coursesConfig={coursesConfig} overviews={overviews} />} />

            {config.customPages?.map((page, idx) => {
              // Map standard pages path to dynamic import
              const modKey = `../${page.componentPath}`;
              const mod = pageModules[modKey];
              const Component = mod ? (mod as any).default : () => <div>Page not found</div>;
              return (
                <Route key={idx} path={page.path} element={
                  <MainLayout>
                    <Header />
                    <ContentPage>
                      <GuardedPage path={page.path}>
                        <Component />
                      </GuardedPage>
                    </ContentPage>
                  </MainLayout>
                } />
              );
            })}
          </Routes>
        </LearnMDRouter>
      </MDXProvider>
    </LearnMDProvider>
  );
}

export default App;
