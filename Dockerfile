# ─────────────────────────────────────────────────────────
# Dockerfile for STI Classroom System
# Deploys on Render via Docker (PHP 8.5 + Apache)
# ─────────────────────────────────────────────────────────
FROM php:8.5-apache

# PostgreSQL and multibyte validation support.
RUN apt-get update \
    && apt-get install -y --no-install-recommends libpq-dev libonig-dev \
    && docker-php-ext-install pdo pdo_pgsql mbstring \
    && rm -rf /var/lib/apt/lists/*

# Enable Apache mod_rewrite, mod_headers (cache/security headers), and mod_deflate (gzip)
RUN a2enmod rewrite headers deflate

# Configure built-in PHP 8.5 OPcache for immutable container production performance
RUN printf '%s\n' \
    'opcache.enable=1' \
    'opcache.memory_consumption=64' \
    'opcache.interned_strings_buffer=8' \
    'opcache.max_accelerated_files=2000' \
    'opcache.validate_timestamps=0' \
    > /usr/local/etc/php/conf.d/opcache.ini

# Set Apache document root to project root
ENV APACHE_DOCUMENT_ROOT=/var/www/html
RUN sed -ri -e 's!/var/www/html!${APACHE_DOCUMENT_ROOT}!g' \
    /etc/apache2/sites-available/*.conf
RUN sed -ri -e 's!/var/www/!${APACHE_DOCUMENT_ROOT}/!g' \
    /etc/apache2/apache2.conf /etc/apache2/conf-available/*.conf

# Allow .htaccess overrides (needed for rewrite rules)
RUN sed -i '/<Directory \/var\/www\/>/,/<\/Directory>/ s/AllowOverride None/AllowOverride All/' \
    /etc/apache2/apache2.conf

# Copy project files into container
COPY . /var/www/html/

# Set proper permissions
RUN chown -R www-data:www-data /var/www/html

# Render sets the PORT env var (default 10000).
# Use a startup script to configure Apache at runtime.
RUN echo '#!/bin/bash\n\
PORT=${PORT:-10000}\n\
sed -i "s/Listen 80/Listen ${PORT}/" /etc/apache2/ports.conf\n\
sed -i "s/:80/:${PORT}/" /etc/apache2/sites-available/000-default.conf\n\
apache2-foreground' > /usr/local/bin/start.sh && chmod +x /usr/local/bin/start.sh

EXPOSE 10000

CMD ["/usr/local/bin/start.sh"]
