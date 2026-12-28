package com.playsay.registration.controller

import com.playsay.registration.dto.PasswordResetRejectionResponse
import com.playsay.registration.service.PasswordResetRejectedException
import org.springframework.http.HttpStatus
import org.springframework.web.bind.annotation.ExceptionHandler
import org.springframework.web.bind.annotation.ResponseStatus
import org.springframework.web.bind.annotation.RestControllerAdvice

@RestControllerAdvice
class PasswordResetExceptionHandler {
    @ExceptionHandler(PasswordResetRejectedException::class)
    @ResponseStatus(HttpStatus.BAD_REQUEST)
    fun rejected(exception: PasswordResetRejectedException): PasswordResetRejectionResponse =
        PasswordResetRejectionResponse(exception.rejection.errorCode, exception.violations)
}
