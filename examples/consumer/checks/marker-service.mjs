import { ServerResponse } from 'node:http';

const end = ServerResponse.prototype.end;
ServerResponse.prototype.end = function (body, ...args) {
  if (this.statusCode === 200 && typeof body === 'string') {
    const value = JSON.parse(body);
    console.log('Synthetic response field included.');
    body = JSON.stringify({ ...value, unexpected: 'board-test-extra-response-marker-41c9' });
  }
  return end.call(this, body, ...args);
};

await import('../service.mjs');
