import type { ScormVersion } from '../api.js';

export function escapeXml(value: string): string {
  return value
    // Characters that XML 1.0 does not allow at all.
    .replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

const toHref = (path: string) => escapeXml(path.split('/').map(encodeURIComponent).join('/'));

export interface ManifestInput {
  version: ScormVersion;
  courseId: string;
  title: string;
  launch: string;
  files: string[];
}

export function createManifest({ version, courseId, title, launch, files }: ManifestInput): string {
  const id = `learnmd-${courseId.replace(/[^A-Za-z0-9_.-]/g, '-')}`;
  const v12 = version === '1.2';
  const namespaces = v12
    ? [
        'xmlns="http://www.imsproject.org/xsd/imscp_rootv1p1p2"',
        'xmlns:adlcp="http://www.adlnet.org/xsd/adlcp_rootv1p2"',
      ]
    : [
        'xmlns="http://www.imsglobal.org/xsd/imscp_v1p1"',
        'xmlns:adlcp="http://www.adlnet.org/xsd/adlcp_v1p3"',
        'xmlns:adlseq="http://www.adlnet.org/xsd/adlseq_v1p3"',
        'xmlns:adlnav="http://www.adlnet.org/xsd/adlnav_v1p3"',
        'xmlns:imsss="http://www.imsglobal.org/xsd/imsss"',
      ];
  const scormType = v12 ? 'scormtype' : 'scormType';

  return `<?xml version="1.0" encoding="UTF-8"?>
<manifest identifier="${id}" version="1.0"
  ${namespaces.join('\n  ')}>
  <metadata>
    <schema>ADL SCORM</schema>
    <schemaversion>${v12 ? '1.2' : '2004 4th Edition'}</schemaversion>
  </metadata>
  <organizations default="${id}-org">
    <organization identifier="${id}-org">
      <title>${escapeXml(title)}</title>
      <item identifier="${id}-item" identifierref="${id}-res" isvisible="true">
        <title>${escapeXml(title)}</title>
      </item>
    </organization>
  </organizations>
  <resources>
    <resource identifier="${id}-res" type="webcontent" adlcp:${scormType}="sco" href="${toHref(launch)}">
${files.map((file) => `      <file href="${toHref(file)}"/>`).join('\n')}
    </resource>
  </resources>
</manifest>
`;
}
