FROM alpine:3.23@sha256:469c9ea410b9215eaee7976ba6c0639039b444be8e5d638f7abbada189971eb2 AS patched-jre
COPY gradle/prepare-temurin-jre.sh /prepare-temurin-jre.sh
RUN sh /prepare-temurin-jre.sh

FROM eclipse-temurin:25.0.5_8-jre@sha256:ecdc0adb37bde1a281c4d245a3cd535004b1fc8322d560f5b09463b248c81df0
# Compatible Ubuntu security patch; fail closed if the fixed package is absent.
# The application starts Java directly; the inherited Rockcraft supervisor is unused.
RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install --only-upgrade --no-install-recommends -y apt libapt-pkg7.0 libc-bin libc-gconv-modules-extra libc6 libpcre2-8-0 locales login.defs passwd perl-base \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' apt)" ge 3.2.1ubuntu0.1 \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libapt-pkg7.0)" ge 3.2.1ubuntu0.1 \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libc-bin)" ge 2.43-2ubuntu2.8 \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libc-gconv-modules-extra)" ge 2.43-2ubuntu2.8 \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libc6)" ge 2.43-2ubuntu2.8 \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' locales)" ge 2.43-2ubuntu2.8 \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libpcre2-8-0)" ge 10.46-1ubuntu0.1 \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' login.defs)" ge 1:4.17.4-2ubuntu3.2 \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' passwd)" ge 1:4.17.4-2ubuntu3.2 \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' perl-base)" ge 5.40.1-7ubuntu0.4 \
    && rm -f /usr/bin/pebble \
    && test ! -e /usr/bin/pebble \
    && rm -rf /var/lib/apt/lists/* /opt/java/openjdk
COPY --from=patched-jre /opt/temurin/ /opt/java/openjdk/
RUN java -version && grep -Fx 'IMPLEMENTOR_VERSION="Temurin-25.0.5.1+2"' /opt/java/openjdk/release
WORKDIR /app
RUN addgroup --system playsay && adduser --system --ingroup playsay playsay
COPY registration-service/build/libs/*.jar /app/app.jar
USER playsay
EXPOSE 8085
ENTRYPOINT ["java", "-jar", "/app/app.jar"]
