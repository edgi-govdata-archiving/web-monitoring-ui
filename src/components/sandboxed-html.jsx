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
      sandbox="allow-forms allow-scripts allow-popups"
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
    const base = document.querySelector('base')
      || document.createElement('base');
    base.href = baseUrl;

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

  // Ensure that inline scripts see the correct URL and also cannot randomly
  // navigate by setting `window.location` properties.
  // We *should* load remote scripts through a service workers that applies the
  // same thing to them, but we're not there yet.
  document.querySelectorAll('script').forEach(node => {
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
    let strictDeclaration = code.match(/^['"]use strict['"]\s*;?/s);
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

    node.innerHTML = `${strictDeclaration};(${wrapWithFakeGlobals})(
      '${baseUrl.replace(/'/g, '%27').replace(/\\/, '%5C')}',
      function() {
        let window = this;
        let globalThis = this;
        let self = this;
        let top = this;
        let parent = this;
        let frames = this;
        let document = this.document;
        let location = this.location;
        let opener = this.opener;
        ${code};
      },
    )`;
  });

  return document;
}

function wrapWithFakeGlobals (baseUrl, runnerFunction) {
  const url = new URL(baseUrl);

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
    assign () {},
    reload () {},
    replace () {},
    toString () { return url.href; },

    // Allow setting the hash, since it jsut does in-document navigation.
    set hash (value) {
      window.location.hash = value;
    }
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
        return false;
      }
      return Reflect.set(target, property, value);
    }
  });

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
        return false;
      }
      return Reflect.set(target, property, value);
    }
  });

  runnerFunction.call(fakeWindow);
}
