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
const toId = (value: string) => `learnmd-${value.replace(/[^A-Za-z0-9_.-]/g, '-')}`;

export interface ManifestSco {
  courseId: string;
  title: string;
  launch: string;
  files: string[];
}

export interface ManifestInput {
  version: ScormVersion;
  /** Title of the whole package. */
  title: string;
  /** One per course, in the order the LMS shows them. */
  scos: ManifestSco[];
}

export function createManifest({ version, title, scos }: ManifestInput): string {
  const several = scos.length > 1;
  const id = toId(several ? `package-${scos.map((sco) => sco.courseId).join('_')}` : scos[0].courseId);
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
  const itemId = (sco: ManifestSco) => (several ? toId(`${sco.courseId}-item`) : `${id}-item`);
  const resourceId = (sco: ManifestSco) => (several ? toId(`${sco.courseId}-res`) : `${id}-res`);
  // 2004 offers no navigation between activities unless the organization asks for it.
  const sequencing =
    several && !v12
      ? '\n      <imsss:sequencing>\n        <imsss:controlMode choice="true" flow="true"/>\n      </imsss:sequencing>'
      : '';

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
${scos
  .map(
    (sco) => `      <item identifier="${itemId(sco)}" identifierref="${resourceId(sco)}" isvisible="true">
        <title>${escapeXml(sco.title)}</title>
      </item>`
  )
  .join('\n')}${sequencing}
    </organization>
  </organizations>
  <resources>
${scos
  .map(
    (sco) => `    <resource identifier="${resourceId(sco)}" type="webcontent" adlcp:${scormType}="sco" href="${toHref(sco.launch)}">
${sco.files.map((file) => `      <file href="${toHref(file)}"/>`).join('\n')}
    </resource>`
  )
  .join('\n')}
  </resources>
</manifest>
`;
}
