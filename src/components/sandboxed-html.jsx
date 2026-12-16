import { PureComponent } from 'react';

/**
 * @typedef {Object} SandboxedHtmlProps
 * @property {string} html The HTML source or document to render
 * @property {string} [baseUrl] A base URL to set for the view
 * @property {(HTMLDocument) => HTMLDocument} [transform] An optional transform
 *           function to apply to the document before rendering.
 */

/**
 * Display HTML source code or document in a sandboxed frame.
 *
 * @class SandboxedHtml
 * @extends {PureComponent}
 * @param {SandboxedHtmlProps} props
 */
export default class SandboxedHtml extends PureComponent {
  constructor (props) {
    super(props);
    this._frame = null;
  }

  componentDidMount () {
    this._updateContent();
  }

  componentDidUpdate () {
    this._updateContent();
  }

  render () {
    // 'allow-popups' is needed for addTargetBlank for html-transforms.js
    return <iframe
      sandbox="allow-forms allow-scripts allow-popups allow-downloads"
      ref={frame => { this._frame = frame; }}
    />;
  }

  /**
   * Use the `window.postMessage()` API to send a message to the JS code
   * running in this SandboxedHtml view. To use this, you'll need to keep a ref
   * to this component.
   * @param {any} message
   */
  postMessage (message) {
    if (this._frame) {
      this._frame.contentWindow.postMessage(message, '*');
    }
    else {
      console.warn('Tried to post message with no reference to `_frame`');
    }
  }

  _updateContent () {
    let source = transformSource(this.props.html, document => {
      document = setDocumentBase(document, this.props.baseUrl);
      document = removeInlineCsp(document);
      if (this.props.transform) {
        document = this.props.transform(document) || document;
      }
      return document;
    });

    if (source !== this._frame.getAttribute('srcdoc')) {
      this._frame.setAttribute('srcdoc', source);
    }
  }
}

/**
 * Run a transform function against an HTML source code string or document and
 * return the resulting HTML source code.
 * @private
 *
 * @param {string} source
 * @param {(HTMLDocument) => HTMLDocument} transformer
 * @returns {string}
 */
function transformSource (source, transformer) {
  const parser = new DOMParser();
  let newDocument = parser.parseFromString(source, 'text/html');
  newDocument = transformer(newDocument);
  return `<!doctype html>\n${newDocument.documentElement.outerHTML}`;
}

/**
 * Remove any inline CSP declarations from a document. Since we mess with URLs
 * and resources in order to display the page correctly, a CSP may cause things
 * to fail that otherwise shouldn't.
 *
 * (Note that we already break CSP *headers*, so this doesn't massively change
 * the security situation. We rely on decent sanboxing and other approaches to
 * keep things as secure as we reasonably can.)
 * @private
 *
 * @param {HTMLDocument} document
 * @returns {HTMLDocument}
 */
function removeInlineCsp (document) {
  for (const node of document.querySelectorAll('meta[http-equiv="Content-Security-Policy"]')) {
    node.remove();
  }
  return document;
}

/**
 * Set the `base` URL for a document, which alters where links, images, etc.
 * point to if they do not include a domain name.
 * @private
 *
 * @param {HTMLDocument} document
 * @param {string} baseUrl
 * @returns {HTMLDocument}
 */
function setDocumentBase (document, baseUrl) {
  if (baseUrl) {
    let base = document.querySelector('base');
    if (base) {
      const existingBaseUrl = base.getAttribute('href') || '';
      base.href = new URL(existingBaseUrl, baseUrl).href;
    }
    else {
      base = document.createElement('base');
      base.href = baseUrl;
    }

    // <meta charset> tags don't work unless they are first, so if one is
    // present, modify <head> content *after* it.
    const charsetElement = document.querySelector('meta[charset]');
    let beforeElement = document.head.firstChild;
    if (charsetElement) {
      beforeElement = charsetElement.nextSibling;
    }
    if (beforeElement) {
      beforeElement.parentNode.insertBefore(base, beforeElement);
    }
    else {
      document.head.appendChild(base);
    }
  }

  // Ensure inline scripts don't think they're framed, see the correct URL, and
  // also cannot randomly navigate by setting `window.location` properties.
  // We *should* load remote scripts through a service worker that applies the
  // same thing to them, but we're not there yet.
  //
  // TODO: we should look into using Wombat.js or Wabac.js for this instead.
  // They're designed for doing this (and more!) in web archives. But I'm not
  // sure if it will let us interrupt location changes.
  let injectedSetup = false;
  document.querySelectorAll('script').forEach(node => {
    if (!injectedSetup) {
      injectedSetup = true;
      const setupScript = document.createElement('script');
      setupScript.innerHTML = `(${setupFakeGlobals})('${baseUrl.replace(/'/g, '%27').replace(/\\/, '%5C')}')`;
      node.insertAdjacentElement('beforebegin', setupScript);
    }

    if (node.src) {
      return;
    }

    // TODO: This script should probably be a real function that we stringify
    // so we get nice formatting and linting, etc. Also it probably belongs in
    // html-transforms.js.
    // TODO: Show a banner when a script attempts to set the location instead
    // of just denying it. We generally want the user to know the page tried to
    // redirect! See: https://github.com/edgi-govdata-archiving/web-monitoring-ui/issues/201
    let code = node.innerHTML.trim();

    // Separate out the strict mode declaration, since we need to move it.
    let strictDeclaration = (code.match(/^['"]use strict['"]\s*;?/s) || [''])[0];
    if (strictDeclaration) {
      code = code.slice(strictDeclaration.length);
    }

    // Replace assignments to the global `location` symbol with assignments to
    // `globalThis.location` so our proxy can catch and handle them. Turn this:
    //
    //     location = 'https://somewhere.com/';
    //
    // Into this:
    //
    //     globalThis.location = 'https://somewhere.com/';
    //
    // We wouldn't need this if we could use the `with` statement, but it
    // doesn't work in modules or strict mode.
    //
    // This looks for any instance of `location =` that is:
    // - Not preceded by a const, let, or var declaration.
    // - Not preceded by a character that could be part of an identifier (so
    //   we don't catch `mylocation = `).
    // - Not followed by a character that turns the `=` into another operator.
    code = code.replace(/(?<!const\s+|let\s+|var\s+|[$_.\p{ID_Continue}])location(\s*=[^=>])/ug, (_match, suffix) => {
      return `globalThis.location${suffix}`;
    });

    // Wrap the code in a block instead of a function, so top-level `var`
    // declarations can leak out and become globals. Unfortunately this won't
    // work for `let` or `const`. However, creating globals like this has been
    // pretty frowned upon since before `let` and `const` existed, so scenarios
    // where those declarations will be used to create globals should be rare
    // (also, avoiding that is kind of the point of `let` and `const`).
    //
    // An important caveat here is that this won't let us set the value of
    // `this` like we could if wrapping in a function. It *seems* like the need
    // for this is more rare than the need for globals so far. Short of fully
    // parsing the JS, some wacky future ideas:
    // - Use a function so we can set `this`, but make a list of `var xyz`
    //   seen in the source and add a trailer at the end of the function body
    //   to see if those variables exist. If so, set them on the global object.
    // - Decide whether to use a block or function based on whether
    //   `this.location`, `this.top`, etc. show up in the source.
    // Neither is super accurate, but maybe good enough if we hit problems.
    //
    // NOTE: if you add an entry here, make sure to add it to the
    // implementation(s) in `setupFakeGlobals`!
    node.innerHTML = `${strictDeclaration};{
        let window = ___wm_fake_global___;
        let globalThis = window;
        let self = window;
        let top = window;
        let parent = window;
        let frames = window;
        let document = window.document;
        let location = window.location;
        let opener = window.opener;
        ${code};
    }`;
  });

  return document;
}

function setupFakeGlobals (baseUrl) {
  const url = new URL(baseUrl || window.location.href);

  function escapeHtml (text) {
    return text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  // TODO: should probably only inject the banner into the page once (maybe
  // do it during source transformation instead of at runtime) and unify most
  // of the implementation with the `<meta refresh>` banner in
  // `html-transforms.js`, which this is based on.
  function showRedirectDialog (field, newValue) {
    // NOTE: The use of `document.baseURI` here requires us to have set a
    // `<base>` element correctly in the document. We use this instead of the
    // local `url` variable here because the archived snapshot we are
    // displaying may have included its own customized `<base>`, and we need to
    // incorporate that in order to correctly reflect where this redirects to.
    //
    // This matches browser behavior, where reading `window.location` reflects
    // the actual URL of the page, but *setting* it gets merged with `<base>`.
    const targetUrl = new URL(document.baseURI);
    targetUrl[field] = newValue;
    const target = targetUrl.href;

    const banner = document.createElement('dialog');
    banner.closedBy = 'any';
    banner.className = 'wm-redirect-banner-script';
    Object.assign(banner.style, {
      background: '#fcf8e3',
      border: '1px solid #ddd',
      borderRadius: '5px',
      margin: '1.5em 1em',
      padding: '1em',
      boxShadow: '0px 2px 15px rgba(0, 0, 0, 0.4)',
    });
    banner.innerHTML = `
      <style type="text/css">
        .wm-redirect-banner-script h1 {
          font-size: 2em;
          line-height: 1.4;
          margin: 0 0 0.25em;
        }
        .wm-redirect-banner-script p {
          font-size: 1em;
          line-height: 1.3;
          margin: 0.65em 0;
        }
      </style>
      <h1>Redirect Canceled</h1>
      <p>
        This page contains an automatic redirect that runs
        <em style="font-style: italic !important;">after</em> the page loads
        using JavaScript code.
        Because the redirect happens after the page loads instead of before,
        we can’t show a highlighted comparison of the redirect destination.
      </p>
      <p>
        This page redirects to:
        <a href="${target}" target="_blank" rel="noopener noreferrer">
          <code style="font-family: monospace !important">
            ${escapeHtml(target)}
          </code>
        </a>
      </p>
      <button
        onclick="document.querySelector('.wm-redirect-banner-script').close();"
        style="
          display: block;
          font-size: inherit;
          margin: 1em auto 0.5em;
          padding: 0.1em 1em;
        "
      >Cancel Redirect</button>
    `;
    banner.addEventListener('close', () => banner.remove());
    document.body.append(banner);

    banner.showModal();
  }

  const fakeLocation = {
    // TODO: allow setting href if it only differs by hash.
    get href () { return url.href; },
    get protocol () { return url.protocol; },
    get host () { return url.host; },
    get hostname () { return url.hostname; },
    get port () { return url.port; },
    get pathname () { return url.pathname; },
    get search () { return url.search; },
    get hash () { return url.hash; },
    get origin () { return url.origin; },
    assign (value) { showRedirectDialog('href', value); },
    reload () {},
    replace (value) { showRedirectDialog('href', value); },
    toString () { return url.href; },

    // Allow setting the hash, since it jsut does in-document navigation.
    set hash (value) {
      window.location.hash = value;
    },

    // If something tries to change the location otherwise, show a dialog.
    set href (value) { showRedirectDialog('href', value); },
    set protocol (value) { showRedirectDialog('protocol', value); },
    set host (value) { showRedirectDialog('host', value); },
    set hostname (value) { showRedirectDialog('hostname', value); },
    set port (value) { showRedirectDialog('port', value); },
    set pathname (value) { showRedirectDialog('pathname', value); },
    set search (value) { showRedirectDialog('search', value); },
    set origin (value) { showRedirectDialog('origin', value); },
  };

  const fakeDocument = new Proxy(window.document, {
    get (target, property, receiver) {
      if (property === 'location') {
        return fakeLocation;
      }

      const result = target[property];
      if (typeof result === 'function') {
        return result.bind(target);
      }

      return result;
    },

    set (target, property, value, _receiver) {
      if (property === 'location') {
        fakeLocation.href = value;
        return false;
      }
      return Reflect.set(target, property, value);
    }
  });

  // NOTE: if you add a new window name or other special property in `get()`,
  // make sure to also add it to the wrapped script body in `setDocumentBase`.
  const windowNames = new Set(['self', 'window', 'top', 'globalThis', 'frames', 'parent']);
  const fakeWindow = new Proxy(window, {
    get (target, property, receiver) {
      if (property === 'location') {
        return fakeLocation;
      }
      else if (property === 'opener') {
        return null;
      }
      else if (property === 'document') {
        return fakeDocument;
      }
      else if (windowNames.has(property)) {
        return receiver;
      }

      const result = target[property];
      if (typeof result === 'function') {
        return result.bind(target);
      }

      return result;
    },

    set (target, property, value, _receiver) {
      if (property === 'location') {
        fakeLocation.href = value;
        return false;
      }
      return Reflect.set(target, property, value);
    }
  });

  window.___wm_fake_global___ = fakeWindow;
}
