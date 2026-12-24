'use strict';
const React = require('react');
const { Document, Page, renderToBuffer: render } = require('@react-pdf/renderer');

/**
 * renderToBuffer that keeps our own refusals. When a part of a paper throws ("too long to fit on this
 * sticker"), React 19 hands the error to the nearest boundary; the PDF library has none and would fail with
 * its own "Cannot read properties of null" instead. This catches ours and throws it as it was written.
 */
class KeepError extends React.Component {
  constructor(props) { super(props); this.state = { error: null }; }
  static getDerivedStateFromError(error) { return { error }; }
  render() {
    if (!this.state.error) return this.props.children;
    this.props.caught.error = this.state.error;
    return React.createElement(Document, null, React.createElement(Page));
  }
}

async function renderToBuffer(document) {
  const caught = { error: null };
  const buffer = await render(React.createElement(KeepError, { caught }, document));
  if (caught.error) throw caught.error;
  return buffer;
}

module.exports = { renderToBuffer };
