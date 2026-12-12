/** Escape a string for safe interpolation into HTML text or a quoted attribute. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * The few Tailwind-style classes the page uses, inline: the page shows the
 * Whoop code, so it loads nothing from anywhere else.
 */
const CALLBACK_PAGE_CSS = `
*,::before,::after{box-sizing:border-box;border:0 solid #e5e7eb}
body{margin:0;font-family:ui-sans-serif,system-ui,sans-serif;line-height:1.5}
h2,p,ol{margin:0}
input,button{font:inherit;color:inherit}
button{cursor:pointer}
svg{display:block}
.min-h-screen{min-height:100vh}
.flex{display:flex}.flex-1{flex:1 1 0%}
.items-center{align-items:center}.justify-center{justify-content:center}
.max-w-md{max-width:28rem}.w-full{width:100%}.w-12{width:3rem}.h-12{height:3rem}
.mx-auto{margin-left:auto;margin-right:auto}
.mb-2{margin-bottom:.5rem}.mb-4{margin-bottom:1rem}.mb-6{margin-bottom:1.5rem}
.p-4{padding:1rem}.p-8{padding:2rem}
.px-1{padding-left:.25rem;padding-right:.25rem}.px-3{padding-left:.75rem;padding-right:.75rem}
.px-4{padding-left:1rem;padding-right:1rem}.py-2{padding-top:.5rem;padding-bottom:.5rem}
.space-y-1>*+*{margin-top:.25rem}
.list-decimal{list-style-type:decimal}.list-inside{list-style-position:inside}
.text-center{text-align:center}.text-left{text-align:left}
.text-sm{font-size:.875rem;line-height:1.25rem}.text-xl{font-size:1.25rem;line-height:1.75rem}
.font-medium{font-weight:500}.font-semibold{font-weight:600}
.font-mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
.text-white{color:#fff}.text-gray-400{color:#9ca3af}.text-gray-500{color:#6b7280}.text-gray-600{color:#4b5563}
.text-green-500{color:#22c55e}.text-green-600{color:#16a34a}.text-red-500{color:#ef4444}.text-red-600{color:#dc2626}
.bg-white{background:#fff}.bg-gray-50{background:#f9fafb}.bg-gray-100{background:#f3f4f6}
.bg-blue-600{background:#2563eb}.bg-green-600{background:#16a34a}.hover\\:bg-blue-700:hover{background:#1d4ed8}
.border{border-width:1px}.border-gray-300{border-color:#d1d5db}
.rounded{border-radius:.25rem}.rounded-lg{border-radius:.5rem}
.rounded-l-md{border-top-left-radius:.375rem;border-bottom-left-radius:.375rem}
.rounded-r-md{border-top-right-radius:.375rem;border-bottom-right-radius:.375rem}
.shadow-lg{box-shadow:0 10px 15px -3px rgb(0 0 0/.1),0 4px 6px -4px rgb(0 0 0/.1)}
.transition-colors{transition:background-color .15s,color .15s}
.focus\\:outline-none:focus{outline:2px solid transparent;outline-offset:2px}
.focus\\:ring-2:focus{box-shadow:0 0 0 2px #3b82f6}
`;

/**
 * HTML for GET /callback, the Whoop OAuth redirect target. It only displays
 * the authorization code for the operator to paste into `npm run whoop:auth`.
 * Every query value is attacker-controllable (anyone can craft a /callback
 * link), so all of them are HTML-escaped. A repeated parameter uses its first value.
 */
export function renderWhoopCallbackPage(params: URLSearchParams): string {
  const code = params.getAll('code')[0];
  const error = params.getAll('error')[0];
  const errorDescription = params.getAll('error_description')[0];

  let content: string;
  let statusClass: string;
  let icon: string;

  if (error) {
    // OAuth error
    statusClass = 'text-red-600';
    icon = `<svg class="w-12 h-12 mx-auto mb-4 text-red-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"></path></svg>`;
    content = `
      <h2 class="text-xl font-semibold ${statusClass} mb-2">Authorization Failed</h2>
      <p class="text-gray-600 mb-4">${escapeHtml(errorDescription || error)}</p>
      <p class="text-sm text-gray-500">Please close this window and try authorizing again.</p>
    `;
  } else if (code) {
    // Success - show the code
    statusClass = 'text-green-600';
    icon = `<svg class="w-12 h-12 mx-auto mb-4 text-green-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z"></path></svg>`;
    content = `
      <h2 class="text-xl font-semibold ${statusClass} mb-4">Authorization Successful</h2>
      <p class="text-gray-600 mb-2">Your authorization code:</p>
      <div class="flex mb-6">
        <input
          type="text"
          id="code"
          value="${escapeHtml(code)}"
          readonly
          class="flex-1 px-3 py-2 border border-gray-300 rounded-l-md bg-gray-50 font-mono text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
        />
        <button
          onclick="copyCode()"
          id="copyBtn"
          class="px-4 py-2 bg-blue-600 text-white rounded-r-md hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500 transition-colors"
        >
          Copy
        </button>
      </div>
      <div class="text-left text-sm text-gray-600">
        <p class="font-medium mb-2">Next steps:</p>
        <ol class="list-decimal list-inside space-y-1">
          <li>Copy the code above</li>
          <li>Return to your terminal</li>
          <li>Paste the code when prompted</li>
          <li>Close this window</li>
        </ol>
      </div>
    `;
  } else {
    // No code or error - direct visit
    statusClass = 'text-gray-600';
    icon = `<svg class="w-12 h-12 mx-auto mb-4 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"></path></svg>`;
    content = `
      <h2 class="text-xl font-semibold ${statusClass} mb-2">No Authorization Code</h2>
      <p class="text-gray-600 mb-4">This page is used to receive OAuth authorization codes from Whoop.</p>
      <p class="text-sm text-gray-500">To authorize, run <code class="bg-gray-100 px-1 rounded">npm run whoop:auth</code> and follow the instructions.</p>
    `;
  }

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Whoop Authorization - Domestique</title>
<style>${CALLBACK_PAGE_CSS}</style>
</head>
<body class="min-h-screen bg-gray-100 flex items-center justify-center p-4">
<div class="bg-white rounded-lg shadow-lg p-8 max-w-md w-full text-center">
  ${icon}
  ${content}
</div>
<script>
  function copyCode() {
    const codeInput = document.getElementById('code');
    const copyBtn = document.getElementById('copyBtn');
    if (codeInput) {
      navigator.clipboard.writeText(codeInput.value).then(() => {
        copyBtn.textContent = 'Copied!';
        copyBtn.classList.remove('bg-blue-600', 'hover:bg-blue-700');
        copyBtn.classList.add('bg-green-600');
        setTimeout(() => {
          copyBtn.textContent = 'Copy';
          copyBtn.classList.remove('bg-green-600');
          copyBtn.classList.add('bg-blue-600', 'hover:bg-blue-700');
        }, 2000);
      });
    }
  }
</script>
</body>
</html>`;

  return html;
}
