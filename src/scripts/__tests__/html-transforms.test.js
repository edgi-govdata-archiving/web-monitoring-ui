import {
  removeClientRedirect,
  removeStyleAndScript,
  addTargetBlank
} from '../html-transforms';


describe('HtmlTransforms module', () => {
  const parser = new DOMParser();

  test('removeStyleAndScript removes stylesheets, inline styles, and scripts', () => {
    let document = parser.parseFromString(`<!doctype html>
      <html>
        <head>
          <link rel="canonical" href="somewhere.html" id="non-style-link">
          <link rel="stylesheet" type="text/css" href="sheet.css" id="external-sheet">
          <link rel="stylesheet prefetch" type="text/css" href="sheet.css" id="external-sheet">
          <script type="text/javascript" src="script.js"></script>
          <script type="text/javascript">
            console.log('Inline javascript!');
          </script>
        </head>
        <body>
          <style type="text/css">
            body { background: purple; }
          </style>
          <h1 style="color: orange;">Hello</h1>
        </body>
      </html>
    `, 'text/html');

    document = removeStyleAndScript(document);
    expect(document.getElementById('non-style-link')).toBeInstanceOf(Element);
    expect(document.getElementById('external-sheet')).toBeNull();
    expect(document.querySelector('script')).toBeNull();
    expect(document.querySelector('style')).toBeNull();
    expect(document.querySelector('h1').style.color).toBe('');
  });

  test('removeStyleAndScript does not remove diff styles and scripts', () => {
    let document = parser.parseFromString(`<!doctype html>
      <html>
        <head>
          <style id="wm-diff-style" type="text/css">
            ins {text-decoration: none; background-color: #d4fcbc;}
          </style>
          <style class="wm-diff-other" type="text/css">
            del {text-decoration: none; background-color: #d4fcbc;}
          </style>
        </head>
        <body>
          <h1 style="color: orange;">Hello</h1>
          <script id="wm-diff-script">
            console.log('Hi!');
          </script>
        </body>
      </html>
    `, 'text/html');

    document = removeStyleAndScript(document);
    expect(document.getElementById('wm-diff-style')).toBeInstanceOf(Element);
    expect(document.getElementById('wm-diff-script')).toBeInstanceOf(Element);
    expect(document.querySelector('.wm-diff-other')).toBeInstanceOf(Element);
    expect(document.querySelector('.wm-diff-other')).toBeInstanceOf(Element);
  });

  describe('removeClientRedirect', () => {

    test('removes meta refresh elements', () => {
      let document = parser.parseFromString(`<!doctype html>
        <html>
          <head>
            <meta charset="utf-8">
            <title>Test!</title>
            <meta http-equiv="refresh" content="0; url=https://www.epa.gov/pi" />
            <meta name="description" content="THIS IS A TEST" />
          </head>
          <body>
            <h1 style="color: orange;">Hello</h1>
          </body>
        </html>
      `, 'text/html');

      document = removeClientRedirect(document);
      const metas = document.querySelectorAll('meta');
      expect(metas).toHaveLength(2);
      expect(metas[0].getAttribute('charset')).toEqual('utf-8');
      expect(metas[1]).toHaveProperty('name', 'description');
    });

    test('displays a banner when meta refresh elements are present', () => {
      let document = parser.parseFromString(`<!doctype html>
        <html>
          <head>
            <meta http-equiv="refresh" content="0; url=https://www.epa.gov/pi" />
          </head>
          <body>
            <h1 style="color: orange;">Hello</h1>
          </body>
        </html>
      `, 'text/html');

      document = removeClientRedirect(document);
      const banner = document.querySelector('.wm-redirect-banner');
      expect(banner).toBeInstanceOf(HTMLElement);
      expect(banner.innerHTML).toContain('redirect');
    });

  });

  test('addTargetBlank adds a target attribute of "_blank" to <a> tags', () => {
    let document = parser.parseFromString(`<!doctype html>
      <html>
        <head>
          <link rel='canonical' href='somewhere.html' id='non-style-link'>
          <link rel='stylesheet' type='text/css' href='sheet.css' id='external-sheet'>
          <script type='text/javascript' src='script.js'></script>
          <script type='text/javascript'>
            console.log('Inline javascript!');
          </script>
        </head>
        <body>
          <style type='text/css'>
            body { background: purple; }
          </style>
          <a href='google.com' id='goo'>Goo test</a>
          <h1 style='color: orange;' id='orange'>Hello</h1>
        </body>
      </html>
      `, 'text/html');

    document = addTargetBlank(document);
    expect(document.getElementById('goo').target).toEqual('_blank');
    expect(document.getElementById('orange').target).toBeFalsy();
  });

  test('addTargetBlank does not add target="_blank" to intra-page links', () => {
    let document = parser.parseFromString(`<!doctype html>
      <html>
        <body>
          <a href='#section1' id='intra-page'>Jump to section</a>
          <a href='#' id='hash-only'>Hash only</a>
          <a href='https://example.com' id='external'>External link</a>
        </body>
      </html>
      `, 'text/html');

    document = addTargetBlank(document);
    expect(document.getElementById('intra-page').target).toEqual('');
    expect(document.getElementById('hash-only').target).toEqual('');
    expect(document.getElementById('external').target).toEqual('_blank');

    // Intra-page links should have onclick handlers for smooth scrolling
    expect(document.getElementById('intra-page').getAttribute('onclick')).toContain('scrollIntoView');
    expect(document.getElementById('intra-page').getAttribute('onclick')).toContain('smooth');
    expect(document.getElementById('hash-only').getAttribute('onclick')).toContain('scrollTo');
    expect(document.getElementById('hash-only').getAttribute('onclick')).toContain('smooth');
  });

  test('addTargetBlank does not add target="_blank" to javascript: links', () => {
    let document = parser.parseFromString(`<!doctype html>
      <html>
        <body>
          <a href='javascript:void(0)' id='js-void'>JS void</a>
          <a href='javascript:alert("hi")' id='js-alert'>JS alert</a>
          <a href='https://example.com' id='external'>External link</a>
        </body>
      </html>
      `, 'text/html');

    document = addTargetBlank(document);
    expect(document.getElementById('js-void').target).toEqual('');
    expect(document.getElementById('js-alert').target).toEqual('');
    expect(document.getElementById('external').target).toEqual('_blank');
  });

  test('addTargetBlank preserves existing onclick handlers on intra-page links', () => {
    let document = parser.parseFromString(`<!doctype html>
      <html>
        <body>
          <a href='#' onclick='doSomething()' id='existing-onclick'>Has onclick</a>
          <a href='#section' onclick='doOther()' id='section-onclick'>Section with onclick</a>
          <a href='#section' id='no-onclick'>No onclick</a>
        </body>
      </html>
      `, 'text/html');

    document = addTargetBlank(document);
    // Existing onclick handlers should be preserved
    expect(document.getElementById('existing-onclick').getAttribute('onclick')).toEqual('doSomething()');
    expect(document.getElementById('section-onclick').getAttribute('onclick')).toEqual('doOther()');
    // Links with existing onclick should NOT get target="_blank"
    expect(document.getElementById('existing-onclick').target).toEqual('');
    expect(document.getElementById('section-onclick').target).toEqual('');
    // Links without existing onclick should get our scroll handler
    expect(document.getElementById('no-onclick').getAttribute('onclick')).toContain('scrollIntoView');
  });

  test('addTargetBlank adds a target attribute of "_blank" to <area> tags', () => {
    let document = parser.parseFromString(`<!doctype html>
      <html>
        <head>
          <link rel='canonical' href='somewhere.html' id='non-style-link'>
          <link rel='stylesheet' type='text/css' href='sheet.css' id='external-sheet'>
          <script type='text/javascript' src='script.js'></script>
          <script type='text/javascript'>
            console.log('Inline javascript!');
          </script>
        </head>
        <body>
          <style type='text/css'>
            body { background: purple; }
          </style>
          <img usemap="#map" src="/someimage.jpg" height="60" width="209">
          <map id="map" name="map">
            <area id="goo" alt="Goo test" coords="1,1,261,75" href="google.com" shape="rect">
          </map>
          <h1 style='color: orange;' id='orange'>Hello</h1>
        </body>
      </html>
      `, 'text/html');

    document = addTargetBlank(document);
    expect(document.getElementById('goo').target).toEqual('_blank');
    expect(document.getElementById('orange').target).toBeFalsy();
    expect(document.getElementById('non-style-link').target).toBeFalsy();
  });
});
