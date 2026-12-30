import React, { useContext, type AnchorHTMLAttributes } from 'react';
import { Link, UNSAFE_NavigationContext, useInRouterContext } from 'react-router-dom';

/** A file served as it is, such as a PDF, is not an application route. */
const STATIC_FILE = /\.(?!html?$)[a-z0-9]{1,8}$/i;

function RouteLink({ href, ...props }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
  const basename = useContext(UNSAFE_NavigationContext).basename.replace(/\/$/, '');
  // Links written with the deployment path must not get it twice.
  const to = basename && href.startsWith(`${basename}/`) ? href.slice(basename.length) : href;
  return <Link to={to} {...props} />;
}

/**
 * Links written in Markdown: internal ones go through the router, so they work
 * with a base path and with hash routing. Others are left as they are.
 */
export function MDXLink({ href, onClick, ...props }: AnchorHTMLAttributes<HTMLAnchorElement>) {
  const inRouter = useInRouterContext();
  const internal =
    !!href && href.startsWith('/') && !href.startsWith('//') && !STATIC_FILE.test(href.split(/[?#]/)[0]);

  if (internal && inRouter && !props.download) return <RouteLink href={href!} onClick={onClick} {...props} />;

  return (
    <a
      href={href}
      onClick={(event) => {
        onClick?.(event);
        // With a hash router an anchor would replace the route.
        if (!href?.startsWith('#') || href.startsWith('#/') || !window.location.hash.startsWith('#/')) return;
        event.preventDefault();
        document.getElementById(decodeURIComponent(href.slice(1)))?.scrollIntoView();
      }}
      {...props}
    />
  );
}
