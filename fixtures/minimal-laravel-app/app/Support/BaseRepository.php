<?php

namespace App\Support;

abstract class BaseRepository
{
    protected function __construct()
    {
    }

    abstract public function all(): array;
}
