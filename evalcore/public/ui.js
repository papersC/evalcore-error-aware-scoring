// Small helpers for the pages. The pages work without this file; it only adds comfort.
(function () {
  // Show / hide the password.
  document.querySelectorAll('[data-toggle-password]').forEach(function (button) {
    var input = document.getElementById(button.getAttribute('data-toggle-password'));
    if (!input) return;
    button.hidden = false;
    button.addEventListener('click', function () {
      var show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      button.textContent = show ? 'Hide' : 'Show';
    });
  });

  // Ask before a scan is deleted. Without this file, the form still works.
  var dialog = document.getElementById('delete-dialog');
  if (dialog && typeof dialog.showModal === 'function') {
    var pending = null;
    var name = document.getElementById('delete-site');
    document.querySelectorAll('form[data-delete-form]').forEach(function (form) {
      form.addEventListener('submit', function (event) {
        event.preventDefault();
        pending = form;
        if (name) name.textContent = form.getAttribute('data-site') || 'this website';
        dialog.showModal();
      });
    });
    dialog.querySelectorAll('[data-close]').forEach(function (button) {
      button.addEventListener('click', function () { dialog.close(); });
    });
    var confirmButton = dialog.querySelector('[data-confirm]');
    if (confirmButton) {
      confirmButton.addEventListener('click', function () {
        if (pending) pending.submit();
      });
    }
    dialog.addEventListener('click', function (event) {
      if (event.target === dialog) dialog.close();
    });
  }
})();
