// One HLS job per profile. The manifest and completed blobs stay local.
const checkpoint = (() => {
  let connection;
  function open() {
    if (!connection) connection = new Promise((resolve, reject) => {
      const req = indexedDB.open("videodetect-transfer", 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore("job");
        req.result.createObjectStore("parts");
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => { connection = undefined; reject(req.error); };
    });
    return connection;
  }
  async function access(store, mode, fn) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(store, mode);
      const request = fn(tx.objectStore(store));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error || Error("No se pudo guardar el avance en disco."));
    });
  }
  return {
    load: () => access("job", "readonly", s => s.get("active")),
    save: job => access("job", "readwrite", s => s.put(job, "active")),
    get: index => access("parts", "readonly", s => s.get(index)),
    put: (index, blob) => access("parts", "readwrite", s => s.put(blob, index)),
    async clear() {
      const db = await open();
      await new Promise((resolve,reject) => {
        const tx = db.transaction(["job", "parts"], "readwrite");
        tx.objectStore("job").clear();
        tx.objectStore("parts").clear();
        tx.oncomplete = resolve;
        tx.onabort = () => reject(tx.error);
      });
    }
  };
})();
