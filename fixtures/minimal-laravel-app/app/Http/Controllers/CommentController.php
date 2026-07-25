<?php

namespace App\Http\Controllers;

use App\Models\Post;

class CommentController
{
    public function store(int $postId)
    {
        return Post::find($postId);
    }
}
