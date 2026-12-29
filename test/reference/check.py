import json
import os
import sqlite3
import sys

from iphone_backup_decrypt import EncryptedBackup

folder, password = sys.argv[1], sys.argv[2]
backup = EncryptedBackup(backup_directory=folder, passphrase=password)
backup.test_decryption()
found = {}
with backup.manifest_db_cursor() as cursor:
    cursor.execute("select domain, relativePath from Files where flags = 1 order by domain, relativePath")
    for domain, path in cursor.fetchall():
        try:
            found[f"{domain}/{path}"] = len(backup.extract_file_as_bytes(path, domain_like=domain))
        except Exception as error:
            found[f"{domain}/{path}"] = type(error).__name__
print(json.dumps(found, indent=1, sort_keys=True))
