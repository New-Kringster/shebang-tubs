// Plain JavaScript without other imports: ops/ uses it on machines whose Node is too old to run TypeScript.
// Only public GitHub release downloads may redirect to GitHub's asset storage.
/**
 * @param {string | URL} source
 * @param {number} [timeout] for all of it, in milliseconds
 * @param {typeof fetch} [get]
 * @returns {Promise<Response>}
 * Throws an error with the `status` of an answer that has no file and leads nowhere.
 */
export async function download(source, timeout=60000, get=fetch) {
  let url = new URL(source);
  const github = url.origin === 'https://github.com' && url.pathname.includes('/releases/');
  const signal = AbortSignal.timeout(timeout);
  let status;
  for (let i=0;i<5;i++) {
    const response = await get(url,{redirect:'manual',signal});
    if (response.status===200) return response;
    status = response.status;
    await response.body?.cancel();
    const location = response.headers.get('location');
    if (!github || !location || ![301,302,303,307,308].includes(response.status)) break;
    url = new URL(location,url);
    if (!['https://github.com','https://release-assets.githubusercontent.com','https://objects.githubusercontent.com'].includes(url.origin)) break;
  }
  throw Object.assign(Error('release download failed'),{status});
}
