import React from 'react';
import htm from 'htm';

// Tagged-template helper: html`<div class="x">${value}</div>` creates React elements.
export const html = htm.bind(React.createElement);
