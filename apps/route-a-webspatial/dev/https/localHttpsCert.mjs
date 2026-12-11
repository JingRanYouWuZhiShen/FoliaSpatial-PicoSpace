import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// apps/route-a-webspatial/dev/https/localHttpsCert.mjs
// Zero-dependency pure-Node X.509 v3 self-signed TLS certificate generator with dynamic LAN IPv4 SANs
// so physical PICO headsets over Wi-Fi LAN can access https://<LAN_IP>:5174 with WebXR & OPFS unlocked.

const encodeLength = (length) => {
    if (length < 0x80) return Buffer.from([length]);
    const bytes = [];
    let remaining = length;
    while (remaining > 0) {
        bytes.unshift(remaining & 0xff);
        remaining >>= 8;
    }
    return Buffer.from([0x80 | bytes.length, ...bytes]);
};

const tlv = (tag, content) => Buffer.concat([
    Buffer.from([tag]),
    encodeLength(content.length),
    content,
]);

const seq = (...items) => tlv(0x30, Buffer.concat(items));
const setOf = (...items) => tlv(0x31, Buffer.concat(items));
const explicit = (tagNum, inner) => tlv(0xa0 | tagNum, inner);
const octetString = (buf) => tlv(0x04, buf);
const utf8String = (str) => tlv(0x0c, Buffer.from(str, 'utf8'));
const utcTime = (str) => tlv(0x17, Buffer.from(str, 'ascii'));
const booleanTrue = () => Buffer.from([0x01, 0x01, 0xff]);
const nullVal = () => Buffer.from([0x05, 0x00]);

const bitString = (buf, unusedBits = 0) => tlv(0x03, Buffer.concat([Buffer.from([unusedBits]), buf]));

const integer = (rawBuf) => {
    let buf = Buffer.from(rawBuf);
    while (buf.length > 1 && buf[0] === 0x00 && (buf[1] & 0x80) === 0) {
        buf = buf.subarray(1);
    }
    if (buf.length === 0 || (buf[0] & 0x80) !== 0) {
        buf = Buffer.concat([Buffer.from([0x00]), buf]);
    }
    return tlv(0x02, buf);
};

const oid = (dotStr) => {
    const parts = dotStr.split('.').map(Number);
    const out = [40 * parts[0] + parts[1]];
    for (let i = 2; i < parts.length; i += 1) {
        let value = parts[i];
        if (value === 0) {
            out.push(0);
            continue;
        }
        const chunk = [];
        while (value > 0) {
            chunk.unshift(value & 0x7f);
            value >>>= 7;
        }
        for (let j = 0; j < chunk.length - 1; j += 1) {
            chunk[j] |= 0x80;
        }
        out.push(...chunk);
    }
    return tlv(0x06, Buffer.from(out));
};

const derToPem = (der, label) => {
    const b64 = der.toString('base64');
    const lines = b64.match(/.{1,64}/g) ?? [];
    return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----\n`;
};

export const collectLocalIpv4Addresses = () => {
    const ips = new Set(['127.0.0.1', '10.0.2.2']);
    const interfaces = os.networkInterfaces();
    for (const entries of Object.values(interfaces)) {
        if (!entries) continue;
        for (const entry of entries) {
            if (entry.family === 'IPv4' && entry.address && !entry.address.startsWith('169.254.')) {
                ips.add(entry.address);
            }
        }
    }
    return Array.from(ips).sort();
};

const generateSelfSignedCert = (ips) => {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
        modulusLength: 2048,
    });
    const keyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const spkiDer = publicKey.export({ type: 'spki', format: 'der' });

    const serialBytes = crypto.randomBytes(16);
    serialBytes[0] = (serialBytes[0] & 0x7f) | 0x01;

    const algSha256WithRsa = seq(oid('1.2.840.113549.1.1.11'), nullVal());
    const name = seq(setOf(seq(oid('2.5.4.3'), utf8String('Folia Spatial Local Dev'))));
    // Broad validity window (2024-01-01 to 2030-12-31) prevents clock-skew rejection between PC and headset.
    const validity = seq(utcTime('240101000000Z'), utcTime('301231235959Z'));

    const sanEntries = [
        tlv(0x82, Buffer.from('localhost', 'ascii')),
        ...ips.map((ip) => tlv(0x87, Buffer.from(ip.split('.').map(Number)))),
    ];

    const extensions = seq(
        // basicConstraints: critical, CA:FALSE
        seq(oid('2.5.29.19'), booleanTrue(), octetString(seq())),
        // keyUsage: critical, digitalSignature | keyEncipherment
        seq(oid('2.5.29.15'), booleanTrue(), octetString(bitString(Buffer.from([0xa0]), 5))),
        // extKeyUsage: serverAuth
        seq(oid('2.5.29.37'), octetString(seq(oid('1.3.6.1.5.5.7.3.1')))),
        // subjectAltName
        seq(oid('2.5.29.17'), octetString(seq(...sanEntries))),
    );

    const tbsCertificate = seq(
        explicit(0, integer(Buffer.from([2]))), // X.509 v3
        integer(serialBytes),
        algSha256WithRsa,
        name,
        validity,
        name,
        spkiDer,
        explicit(3, extensions),
    );

    const signature = crypto.sign('sha256', tbsCertificate, privateKey);
    const certDer = seq(tbsCertificate, algSha256WithRsa, bitString(signature, 0));
    const certPem = derToPem(certDer, 'CERTIFICATE');

    const parsed = new crypto.X509Certificate(certPem);
    if (!parsed.verify(publicKey)) {
        throw new Error('[LocalHttpsCert] Self-signed X.509 certificate verification failed');
    }

    return { key: keyPem, cert: certPem };
};

export const resolveLocalHttpsCert = (cacheDir) => {
    const ips = collectLocalIpv4Addresses();
    const keyPath = path.join(cacheDir, 'pico-lan-key.pem');
    const certPath = path.join(cacheDir, 'pico-lan-cert.pem');
    const metaPath = path.join(cacheDir, 'pico-lan-meta.json');

    try {
        if (fs.existsSync(keyPath) && fs.existsSync(certPath) && fs.existsSync(metaPath)) {
            const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
            if (Array.isArray(meta?.ips) && JSON.stringify(meta.ips) === JSON.stringify(ips)) {
                const key = fs.readFileSync(keyPath, 'utf-8');
                const cert = fs.readFileSync(certPath, 'utf-8');
                new crypto.X509Certificate(cert);
                return { key, cert, ips };
            }
        }
    } catch {
        // Regenerate if cached cert is unreadable or corrupted
    }

    const { key, cert } = generateSelfSignedCert(ips);
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(keyPath, key, 'utf-8');
    fs.writeFileSync(certPath, cert, 'utf-8');
    fs.writeFileSync(metaPath, JSON.stringify({ ips, generatedAt: new Date().toISOString() }, null, 2), 'utf-8');

    return { key, cert, ips };
};
