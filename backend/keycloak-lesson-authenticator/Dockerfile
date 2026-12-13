FROM gradle:9.5.1-jdk25-alpine AS provider-build
WORKDIR /workspace
COPY build.gradle.kts /workspace/build.gradle.kts
COPY settings.gradle.kts /workspace/settings.gradle.kts
COPY src /workspace/src
RUN gradle --no-daemon clean jar

FROM gradle:8.14.3-jdk21-alpine AS server-runtime-build
USER root
# Maven version/checksum match the official Keycloak 26.8.2 wrapper.
RUN wget -q https://repo.maven.apache.org/maven2/org/apache/maven/apache-maven/3.9.16/apache-maven-3.9.16-bin.zip -O /tmp/maven.zip \
    && printf '%s  %s\n' 'ed41650d42485cfc243fad22158caf9cbb5dc408ce7a09ddb94dd42a019de929ca43065bfa450612cf12bf78b5cafa3884b96c090de326ff590448c933454af3' '/tmp/maven.zip' | sha512sum -c - \
    && unzip -q /tmp/maven.zip -d /opt \
    && rm /tmp/maven.zip \
    && chmod +x /opt/apache-maven-3.9.16/bin/mvn
WORKDIR /workspace/server-runtime
ENV MAVEN_OPTS="-Xmx768m -XX:MaxMetaspaceSize=256m"
COPY server-runtime/pom.xml server-runtime/settings.xml server-runtime/VerifyNetty.java server-runtime/VerifyVertx.java server-runtime/VerifyRuntime.java server-runtime/build-only-risk-sha256.txt ./
COPY server-runtime/src ./src
COPY --from=provider-build /workspace/build/libs/keycloak-lesson-authenticator-1.0.0.jar /tmp/keycloak-provider.jar
RUN /opt/apache-maven-3.9.16/bin/mvn -B -ntp -s settings.xml package \
    && test -f target/lib/lib/main/com.google.guava.guava-33.7.2-jre.jar \
    && test -f target/lib/lib/main/com.microsoft.sqlserver.mssql-jdbc-13.6.3.jre11.jar \
    && test "$(find target/lib/lib/main -name 'com.microsoft.sqlserver.mssql-jdbc-*.jar' | wc -l)" -eq 1 \
    && test "$(find target/lib/lib/main -name 'com.google.guava.guava-*.jar' | wc -l)" -eq 1 \
    && java VerifyNetty.java target/lib/lib/main > target/netty-security-inventory.tsv \
    && java VerifyVertx.java target/lib/lib/main > target/vertx-security-inventory.tsv \
    && java VerifyRuntime.java target/lib build-only-risk-sha256.txt /tmp/keycloak-provider.jar > target/server-runtime-sha256.txt

# Use the upstream Keycloak distribution and UBI 9 layout with the fixed
# Temurin 21 trust store. Keep the package manager out of the final image.
FROM quay.io/keycloak/keycloak@sha256:b12c63c23040beff917078db3d32acfefae21383dc96362cd4b47dd7a9e3ec43 AS keycloak-base
FROM eclipse-temurin:21.0.13.1_2-jre-ubi9-minimal@sha256:8ab387409bc527261162095ad1693b463c69380684645da5119d39ee32a36e94 AS temurin
FROM registry.access.redhat.com/ubi9/ubi@sha256:b53a088876cc7b894a4facb45f9e9833bd13f33c017208932ad24d263314c7b9 AS os-build
RUN dnf --installroot /mnt/rootfs --releasever 9 --setopt=install_weak_deps=False --nodocs -y install \
        bash coreutils-single glibc-langpack-en findutils ca-certificates tzdata libstdc++ zlib \
    && rpm --root /mnt/rootfs -q glibc-2.34-290.el9_9.2 glibc-common-2.34-290.el9_9.2 glibc-langpack-en-2.34-290.el9_9.2 \
    && dnf --installroot /mnt/rootfs --releasever 9 clean all \
    && cd /mnt/rootfs/etc \
    && for file in hosts hostname resolv.conf; do if [ -e "$file" ]; then mv "$file" /mnt/; fi; done

FROM registry.access.redhat.com/ubi9/ubi-micro@sha256:9a20f9b755ac6d976f5259bc482b244d61afc340fd3b435f4465d5b4c7ba6d50 AS keycloak-patched
ENV LANG=en_US.UTF-8 KC_RUN_IN_CONTAINER=true JAVA_HOME=/opt/java/openjdk
ENV PATH="/opt/java/openjdk/bin:${PATH}"
# Do not copy virtual filesystems or container-managed mounts into Kaniko.
COPY --from=os-build /mnt/rootfs/usr/ /usr/
COPY --from=os-build /mnt/rootfs/etc/ /etc/
COPY --from=os-build /mnt/rootfs/var/lib/ /var/lib/
COPY --from=temurin /opt/java/openjdk/ /opt/java/openjdk/
RUN echo "keycloak:x:0:root" >> /etc/group \
    && echo "keycloak:x:1000:0:keycloak user:/opt/keycloak:/sbin/nologin" >> /etc/passwd \
    && grep -Fx 'IMPLEMENTOR_VERSION="Temurin-21.0.13.1+2"' /opt/java/openjdk/release \
    && java -version
USER 1000
EXPOSE 8080 8443 9000

# Rebuild the complete mutable-jar dependency model with the patched runtime.
FROM keycloak-patched AS keycloak-build
COPY --from=keycloak-base --chown=1000:0 /opt/keycloak/ /opt/keycloak/
RUN rm -rf /opt/keycloak/lib
COPY --chown=1000:0 --from=server-runtime-build /workspace/server-runtime/target/lib/ /opt/keycloak/lib/
COPY --chown=1000:0 --from=server-runtime-build /workspace/server-runtime/target/netty-security-inventory.tsv /opt/keycloak/netty-security-inventory.tsv
COPY --chown=1000:0 --from=server-runtime-build /workspace/server-runtime/target/vertx-security-inventory.tsv /opt/keycloak/vertx-security-inventory.tsv
COPY --chown=1000:0 --from=server-runtime-build /workspace/server-runtime/target/server-runtime-sha256.txt /opt/keycloak/server-runtime-sha256.txt
COPY --chown=1000:0 --from=provider-build /workspace/build/libs/keycloak-lesson-authenticator-1.0.0.jar /opt/keycloak/providers/keycloak-lesson-authenticator-1.0.0.jar
# These build-time options match both existing environment charts and avoid
# reaugmentation during a memory-constrained native DEV startup.
RUN touch -m --date=@1743465600 /opt/keycloak/providers/keycloak-lesson-authenticator-1.0.0.jar \
    && JAVA_OPTS_KC_HEAP="-Xms128m -Xmx512m" /opt/keycloak/bin/kc.sh build --db=postgres --health-enabled=true --metrics-enabled=true --cache=local --http-relative-path=/keycloak/ \
    && cd /opt/keycloak && sha256sum -c server-runtime-sha256.txt

FROM keycloak-patched
COPY --chown=1000:0 --from=keycloak-build /opt/keycloak/ /opt/keycloak/
COPY --chown=1000:0 server-runtime/entrypoint.sh /opt/keycloak/bin/playsay-entrypoint.sh
RUN chmod 755 /opt/keycloak/bin/playsay-entrypoint.sh \
    && touch -m --date=@1743465600 /opt/keycloak/providers/keycloak-lesson-authenticator-1.0.0.jar
ENTRYPOINT ["/opt/keycloak/bin/playsay-entrypoint.sh"]
