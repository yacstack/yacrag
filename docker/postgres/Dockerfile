# Postgres 18 with pgvector and pg_textsearch (BM25), built from source.
# Used for the RAG database in development and as the reference image for operators.
FROM postgres:18-trixie AS build
ARG PGVECTOR_VERSION=v0.8.7
ARG PG_TEXTSEARCH_VERSION=v1.6.1
RUN apt-get update && apt-get install -y --no-install-recommends \
      build-essential git ca-certificates postgresql-server-dev-18 \
    && rm -rf /var/lib/apt/lists/*
RUN git clone --depth 1 --branch ${PGVECTOR_VERSION} https://github.com/pgvector/pgvector.git /src/pgvector \
    && cd /src/pgvector && make OPTFLAGS="" && make install DESTDIR=/out
RUN git clone --depth 1 --branch ${PG_TEXTSEARCH_VERSION} https://github.com/timescale/pg_textsearch.git /src/pg_textsearch \
    && cd /src/pg_textsearch && make && make install DESTDIR=/out

FROM postgres:18-trixie
COPY --from=build /out/ /
COPY init.sql /docker-entrypoint-initdb.d/10-extensions.sql
CMD ["postgres", "-c", "shared_preload_libraries=pg_textsearch"]
