// WebView2 can create DevToolsActivePort before it releases the file or finishes the first line.
export async function waitForDebugPort(read, sleep) {
  for (let i = 0; i < 80; i++) {
    try {
      const match = /^(\d{1,5})\r?\n/.exec(read());
      if (match && Number(match[1]) > 0 && Number(match[1]) <= 65535) return Number(match[1]);
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'EBUSY') throw error;
    }
    await sleep(250);
  }
}
