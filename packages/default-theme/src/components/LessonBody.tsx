import React, { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

const OWN_HEADING = 'h1:not([data-learnmd-lesson-title])';

/**
 * Adds the lesson title as h1 unless the content already has one, whether it
 * comes from the lesson or from a plugin slot.
 */
export function LessonBody({ title, children }: { title: string; children: ReactNode }) {
  const body = useRef<HTMLDivElement>(null);
  const [hasHeading, setHasHeading] = useState(false);

  useLayoutEffect(() => {
    const node = body.current;
    if (!node) return;
    const check = () => setHasHeading(node.querySelector(OWN_HEADING) !== null);
    check();
    // Slot components and lazy content can arrive later.
    const observer = new MutationObserver(check);
    observer.observe(node, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);

  return (
    <div ref={body}>
      {title && !hasHeading && <h1 data-learnmd-lesson-title="">{title}</h1>}
      {children}
    </div>
  );
}
