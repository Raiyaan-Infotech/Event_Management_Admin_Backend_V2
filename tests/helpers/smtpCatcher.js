/** A mail server that delivers nothing: it accepts every email and keeps it in `mails`. */
const net = require('net');

module.exports = (port = 0) => new Promise((resolve) => {
    const mails = [];
    const server = net.createServer((socket) => {
        let data = null, to = [], buffer = '';
        const say = (line) => socket.write(`${line}\r\n`);
        say('220 catcher');
        socket.on('error', () => {});
        socket.on('data', (chunk) => {
            buffer += chunk.toString('latin1');
            let end;
            while ((end = buffer.indexOf('\r\n')) >= 0) {
                const line = buffer.slice(0, end);
                buffer = buffer.slice(end + 2);
                if (data !== null) {
                    if (line === '.') { mails.push({ to, raw: data }); data = null; to = []; say('250 kept'); } else data += `${line}\n`;
                } else if (/^DATA/i.test(line)) { data = ''; say('354 go'); } else if (/^QUIT/i.test(line)) { say('221 bye'); socket.end(); } else {
                    if (/^RCPT TO:<(.+?)>/i.test(line)) to.push(/^RCPT TO:<(.+?)>/i.exec(line)[1]);
                    say('250 ok');
                }
            }
        });
    });
    server.listen(port, '127.0.0.1', () => resolve({ mails, port: server.address().port, close: () => new Promise((r) => { server.close(r); }) }));
});
