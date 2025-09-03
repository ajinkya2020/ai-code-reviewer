document.addEventListener('DOMContentLoaded', () => {
  chrome.storage.sync.get({ apiKey: '', model: 'gpt-4o-mini' }, ({ apiKey, model }) => {
    document.getElementById('apiKey').value = apiKey;
    document.getElementById('model').value = model;
  });

  document.getElementById('save').addEventListener('click', () => {
    const apiKey = document.getElementById('apiKey').value.trim();
    const model = document.getElementById('model').value;
    chrome.storage.sync.set({ apiKey, model }, () => {
      const st = document.getElementById('status');
      st.textContent = 'Saved!';
      setTimeout(() => st.textContent = '', 1500);
    });
  });
});