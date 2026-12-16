#!/bin/sh
# Installs Moodle on the first start, then runs Apache.
set -e
cd /var/www/html
until php -r 'exit(@pg_connect("host=db dbname=moodle user=moodle password=moodle") ? 0 : 1);'; do sleep 2; done
if ! php -r 'define("CLI_SCRIPT",1);define("ABORT_AFTER_CONFIG",1);require "config.php";$c=pg_connect("host=db dbname=moodle user=moodle password=moodle");exit(pg_num_rows(pg_query($c,"select 1 from pg_tables where tablename=\x27mdl_config\x27"))?0:1);'; then
  su -s /bin/sh www-data -c "php admin/cli/install_database.php --agree-license --lang=en --fullname='Acme Academy' --shortname=acme --adminuser=admin --adminpass='${MOODLE_ADMIN_PASSWORD:-Admin-1234}' --adminemail=admin@example.com"
fi
exec docker-php-entrypoint "$@"
