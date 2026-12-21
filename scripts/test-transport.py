"""One direct MyBusinessCRM-test TLS probe. No credentials, startup packet or SQL."""
from pathlib import Path
import ipaddress
import socket
import ssl
import struct
import subprocess
import sys

PROJECT = 'ojwczpkaubyiiafrfzwb'
HOST = 'db.' + PROJECT + '.supabase.co'
CA = Path.home() / '.config' / 'mybusinesscrm-test' / 'ca.crt'


def mac_network():
    # Report capability only. Never print addresses, gateway or interface names.
    def output(*args):
        return subprocess.run(args, timeout=4, capture_output=True, text=True).stdout
    interfaces = output('/sbin/ifconfig', '-a')
    ipv6 = [ipaddress.ip_address(line.split()[1].split('%')[0])
            for line in interfaces.splitlines() if line.strip().startswith('inet6 ')]
    route = output('/sbin/route', '-n', 'get', '-inet6', 'default')
    print('Глобальный IPv6', any(ip.is_global for ip in ipv6))
    print('Маршрут IPv6 по умолчанию', 'interface:' in route)


def verify(context, record):
    family, kind, protocol, _, address = record
    with socket.socket(family, kind, protocol) as conn:
        conn.settimeout(8)
        conn.connect(address)
        # PostgreSQL SSLRequest. Stop before supplying a user or database.
        conn.sendall(struct.pack('!II', 8, 80877103))
        response = conn.recv(1)
        if response != b'S':
            print('Сервер отклонил TLS' if response == b'N' else 'Нет подтверждения TLS')
            return False
        with context.wrap_socket(conn, server_hostname=HOST) as secure:
            print('Прямой TLS подтверждён', secure.version())
            return True


def main():
    if sys.platform == 'darwin':
        mac_network()
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    context.load_verify_locations(cafile=str(CA))
    records = socket.getaddrinfo(HOST, 5432, type=socket.SOCK_STREAM)
    print('Ответы системного DNS', sorted(set(
        'IPv6' if row[0] == socket.AF_INET6 else 'IPv4' for row in records)))
    families = set()
    for record in records:
        if record[0] in families:
            continue
        families.add(record[0])
        try:
            if verify(context, record):
                return 0
        except ssl.SSLCertVerificationError:
            print('Проверка имени или цепочки сертификата не пройдена')
            return 1
        except OSError as error:
            print('Соединение не установлено', type(error).__name__, error.errno)
    return 1


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        print('Проверка недоступна', type(error).__name__)
        sys.exit(1)
