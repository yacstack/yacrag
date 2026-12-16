# Local test Moodle for the moodle connector. Not for production.
FROM moodlehq/moodle-php-apache:8.3
ENV APACHE_DOCUMENT_ROOT=/var/www/html
ADD --keep-git-dir=false https://github.com/moodle/moodle.git#MOODLE_405_STABLE /var/www/html
COPY config.php /var/www/html/config.php
COPY seed.php /opt/seed/seed.php
COPY entrypoint.sh /usr/local/bin/moodle-entrypoint
RUN chmod +x /usr/local/bin/moodle-entrypoint && mkdir -p /var/www/moodledata && chown -R www-data:www-data /var/www/moodledata
ENTRYPOINT ["moodle-entrypoint"]
CMD ["apache2-foreground"]
