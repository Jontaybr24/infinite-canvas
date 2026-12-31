// "Export" next to a canvas and "Import Canvas" above the list: one canvas as one file.

export function exportLink(portalBase, canvas) {
  const a = document.createElement('a');
  a.href = `${portalBase}/api/canvases/${canvas.id}/export`;
  a.download = '';
  a.textContent = 'Export';
  a.title = 'Save this canvas as a file. It holds the drawings and what Safe Mode said, but nothing about the visitors.';
  return a;
}

export function setupImport({ button, input, portalBase, onStatus, onDone }) {
  let left = 0;
  const say = (text) => { button.textContent = text; };

  function send(file) {
    const xhr = new XMLHttpRequest(); // fetch cannot tell how much was sent
    button.disabled = true;
    say('Importing…');
    onStatus(`Importing "${file.name}". Please keep this page open.`);
    const warn = (e) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    xhr.upload.onprogress = (e) => {
      if (!e.lengthComputable) return;
      const pct = Math.floor((e.loaded / e.total) * 100);
      if (pct !== left) say(pct < 100 ? `Importing… ${pct}%` : 'Almost done…');
      left = pct;
    };
    xhr.onloadend = () => {
      window.removeEventListener('beforeunload', warn);
      button.disabled = false;
      say('Import Canvas');
      let data = null;
      try { data = JSON.parse(xhr.responseText); } catch { /* no answer */ }
      if (xhr.status !== 201) {
        onStatus(data?.error || (xhr.status === 413 ? 'The server or its proxy does not accept a file this large.' : 'The import was interrupted. Nothing was added.'), true);
        return;
      }
      const marks = Number(data.canvas.strokeCount).toLocaleString('en-US');
      onStatus(`Imported "${data.canvas.title}" with ${marks} marks. It is in the Gallery now.${data.checking ? ' Safe Mode is checking it again in the background.' : ''}`);
      onDone();
    };
    xhr.open('POST', `${portalBase}/api/canvases/import`);
    xhr.setRequestHeader('Content-Type', 'application/gzip');
    xhr.send(file);
  }

  button.addEventListener('click', () => input.click());
  input.addEventListener('change', () => {
    const file = input.files[0];
    input.value = '';
    if (file) send(file);
  });
}
