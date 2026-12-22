"""Keep indented #pragma endregion on its own line when folding in Zed."""

import json
from pathlib import Path
import re
import shutil
import subprocess
import sys
import threading

END = re.compile(r'\s*#\s*pragma\s+endregion\b')
START = re.compile(r'\s*#\s*pragma\s+region\b')


def messages(stream):
    while header := stream.readline():
        headers = {}
        while header.strip():
            key, value = header.split(b':', 1)
            headers[key.lower()] = value.strip()
            header = stream.readline()
        yield stream.read(int(headers[b'content-length']))


def send(stream, body):
    stream.write(b'Content-Length: %d\r\n\r\n' % len(body) + body)
    stream.flush()


def apply_changes(lines, changes, encoding):
    def index(pos):
        line = lines[pos['line']]
        width = {'utf-8': 1, 'utf-16-le': 2, 'utf-32-le': 4}[encoding]
        return len(line.encode(encoding)[:pos['character'] * width].decode(encoding))

    for change in changes:
        if 'range' not in change:
            lines = change['text'].split('\n')
            continue
        start, end = change['range']['start'], change['range']['end']
        first, last = start['line'], end['line']
        text = lines[first][:index(start)] + change['text'] + lines[last][index(end):]
        lines[first:last + 1] = text.split('\n')
    return lines


def find_clangd():
    system = shutil.which('clangd')
    if system:
        return system

    # In a Dev Container, Zed installs clangd outside PATH.
    local = Path.home() / '.local'
    for root in (local / 'share/zed/languages/clangd', local / 'opt'):
        binaries = [path for path in root.glob('clangd_*/bin/clangd') if path.is_file()]
        if binaries:
            return str(max(binaries, key=lambda path: path.stat().st_mtime))

    raise FileNotFoundError('clangd not found in PATH or Zed installation')


def main():
    clangd = find_clangd()
    server = subprocess.Popen([clangd, *sys.argv[1:]], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
    pending = {}
    encoding = 'utf-16-le'

    def requests():
        documents = {}
        for body in messages(sys.stdin.buffer):
            msg = json.loads(body)
            method = msg.get('method')
            params = msg.get('params') or {}
            if method == 'initialize':
                folding = params['capabilities'].get('textDocument', {}).get('foldingRange', {})
                pending[msg['id']] = ('initialize', folding.get('lineFoldingOnly', False))
            elif method in ('textDocument/didOpen', 'textDocument/didChange',
                            'textDocument/didClose', 'textDocument/foldingRange'):
                doc = params['textDocument']
                uri = doc['uri']
                if method == 'textDocument/didOpen':
                    documents[uri] = doc['text'].split('\n')
                elif method == 'textDocument/didClose':
                    documents.pop(uri, None)
                elif uri in documents and method == 'textDocument/didChange':
                    documents[uri] = apply_changes(documents[uri], params['contentChanges'], encoding)
                elif uri in documents:
                    # Snapshot before forwarding. Edits may arrive before clangd replies.
                    lines = documents[uri]
                    pending[msg['id']] = ('fold', {i for i, line in enumerate(lines)
                                                   if 'endregion' in line and END.match(line)},
                                          {i for i, line in enumerate(lines)
                                           if 'region' in line and START.match(line)})
            send(server.stdin, body)
            if method == "exit":
                break
        server.stdin.close()

    threading.Thread(target=requests, daemon=True).start()
    line_only = False
    for body in messages(server.stdout):
        msg = json.loads(body)
        request = pending.pop(msg.get('id'), None) if 'method' not in msg else None
        if request and request[0] == 'initialize':
            line_only = request[1]
            result = msg.get('result') or {}
            codec = result.get('offsetEncoding') or result.get('capabilities', {}).get('positionEncoding')
            encoding = {'utf-8': 'utf-8', 'utf-32': 'utf-32-le'}.get(codec, 'utf-16-le')
        elif request:
            for fold in msg.get('result') or []:
                # clangd already subtracts one line for line-only clients.
                if (fold['startLine'] in request[2] and
                        fold['endLine'] + int(line_only) in request[1]):
                    fold['endLine'] -= int(not line_only)
                    fold.pop('endCharacter', None)
            body = json.dumps(msg, separators=(',', ':')).encode()
        send(sys.stdout.buffer, body)
    return server.wait()


if __name__ == '__main__':
    sys.exit(main())
