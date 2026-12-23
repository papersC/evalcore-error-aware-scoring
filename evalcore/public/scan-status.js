// Asks the server for the status of the scan every 2 seconds.
// When the scan is finished or failed, the page is loaded again to show the result.
(function () {
  var script = document.currentScript;
  var scanId = script.getAttribute('data-scan-id');

  function check() {
    fetch('/scan/' + encodeURIComponent(scanId) + '/status', {
      headers: { Accept: 'application/json' },
    })
      .then(function (response) {
        // The login has ended: go to the login page instead of asking again and again.
        if (response.status === 401) {
          window.location.assign('/login');
          return null;
        }
        if (!response.ok) throw new Error('Request failed');
        return response.json();
      })
      .then(function (data) {
        if (data === null) return;
        if (data.status === 'done' || data.status === 'failed') {
          window.location.reload();
        } else {
          setTimeout(check, 2000);
        }
      })
      .catch(function () {
        // A short problem with the connection: try again a little later.
        setTimeout(check, 5000);
      });
  }

  setTimeout(check, 2000);
})();
