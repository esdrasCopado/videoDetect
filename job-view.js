function mountJob(panel) {
  panel.innerHTML = `
    <p id="metadata" class="metadata"></p>
    <p id="jobStatus">Preparando la lista…</p>
    <div id="choices" hidden>
      <label id="qualityLabel">Calidad disponible <select id="variant"></select></label>
      <label id="audioLabel" hidden>Audio <select id="audio"></select></label>
      <button id="start" type="button">Descargar variante</button>
    </div>
    <progress id="progress" value="0" max="100"></progress>
    <button id="cancel" type="button">Cancelar</button>
    <button id="access" type="button" hidden></button>
    <p id="detail" class="detail"></p>
    <section id="failure" hidden>
      <h2>Qué puedes intentar</h2>
      <p id="suggestion"></p>
      <details open><summary>Informe técnico</summary><pre id="report"></pre></details>
      <button type="button" id="copyReport">Copiar informe</button>
      <button type="button" id="retrySerial" hidden>Reintentar de uno en uno</button>
      <button type="button" id="retrySaved" hidden>Reintentar con los segmentos guardados</button>
      <button type="button" id="discardSaved" hidden>Descartar segmentos guardados</button>
    </section>
    <p class="notice">Puedes cerrar el panel durante la descarga HLS. Hasta 1.5 GB y 12 000 recursos por descarga.</p>
  `;
  return id => panel.querySelector("#" + (id === "status" ? "jobStatus" : id));
}
const jobText = ["status", "metadata", "detail", "report", "suggestion", "access", "start"];
const jobVisibility = ["choices", "qualityLabel", "audioLabel", "cancel", "access", "progress", "failure", "retrySerial", "retrySaved", "discardSaved"];
