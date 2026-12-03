package com.playsay.aitutor

import org.springframework.boot.autoconfigure.SpringBootApplication
import org.springframework.boot.runApplication

@org.springframework.scheduling.annotation.EnableScheduling
@SpringBootApplication
class AiTutorServiceApplication

fun main(args: Array<String>) {
    runApplication<AiTutorServiceApplication>(*args)
}
