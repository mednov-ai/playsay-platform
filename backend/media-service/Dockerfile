FROM mwader/static-ffmpeg:7.1.1 AS ffmpeg

FROM alpine:3.23 AS youtube-tools
WORKDIR /tools
ADD https://github.com/yt-dlp/yt-dlp/releases/download/2026.07.04/yt-dlp_linux /tools/yt-dlp
ADD https://github.com/denoland/deno/releases/download/v2.6.9/deno-x86_64-unknown-linux-gnu.zip /tools/deno.zip
ADD https://github.com/Brainicism/bgutil-ytdlp-pot-provider/releases/download/1.3.1/bgutil-ytdlp-pot-provider.zip /tools/bgutil-provider.zip
RUN echo "6bbb3d314cde4febe36e5fa1d55462e29c974f63444e707871834f6d8cc210ae  /tools/yt-dlp" | sha256sum -c - \
    && echo "8a677a4b0cea1a25aaecfc70d6c6a288f9ad69af0a92e9e9d513cabaaf3c688f  /tools/deno.zip" | sha256sum -c - \
    && echo "b8ceec7f76143da172aaf5ebeec0c2d218e5680c063b931586bca48567069b38  /tools/bgutil-provider.zip" | sha256sum -c - \
    && chmod 0755 /tools/yt-dlp \
    && unzip /tools/deno.zip -d /tools/deno \
    && chmod 0755 /tools/deno/deno \
    && mkdir -p /tools/yt-dlp-plugins \
    && unzip /tools/bgutil-provider.zip -d /tools/yt-dlp-plugins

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
COPY --from=youtube-tools /tools/yt-dlp /usr/local/bin/yt-dlp
COPY --from=youtube-tools /tools/deno/deno /usr/local/bin/deno
COPY --from=youtube-tools /tools/yt-dlp-plugins /usr/local/lib/yt-dlp-plugins
COPY --from=ffmpeg /ffmpeg /usr/local/bin/ffmpeg
RUN addgroup --system playsay && adduser --system --ingroup playsay playsay
COPY media-service/build/libs/*.jar /app/app.jar
USER playsay
EXPOSE 8082
ENTRYPOINT ["java", "-jar", "/app/app.jar"]
